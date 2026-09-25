import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { crmApi, CRM_EXPORT_PAGE_SIZE } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { PageHeader, Drawer, Surface, Tools, Section } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, fetchAllPages, REPORT_TIME_ZONE, toReportCsv } from '../../utils/csv.js';
import { customerCount, customerDate, customerMoney, customerMoneyFull, customerStatus } from './components/customerDisplay.js';

/* Map column configs onto Anvatrix RecordList items without changing identity linking. */
function directoryRecordItems(rows, columns, getId, actionsFor) {
  return rows.map((row, index) => {
    const id = String(getId?.(row, index) ?? index);
    const cols = columns || [];
    const head = cols[0];
    const cell = (col) => typeof col?.render === 'function' ? col.render(row) : row[col?.key] ?? '—';
    return {
      id,
      title: head ? cell(head) : id,
      meta: cols[1] ? cell(cols[1]) : undefined,
      figure: cols.length > 2 ? cell(cols[cols.length - 1]) : undefined,
      facts: cols.map((col) => ({ k: col.label || col.key, v: cell(col) })),
      actions: actionsFor ? actionsFor(row) : undefined
    };
  });
}


/* Customer Directory (W4-05). Server-side filters and sorts, ranked exact
   search with match context, link coverage, and list state kept in this
   page's own history entry. Criteria are router state, never the URL: a
   search can be a phone number. Browser Back restores them; reloading the
   directory starts clean.

   Link review (W10-02, owner decisions OQ-04 and OQ-05, confirmed 19-Sep-2026): super
   admins and admins see a second tab listing bills and Kitty accounts the
   source cannot tie to one customer record, and correct them with an
   audited link or unlink in a FormDrawer. Source rows are never changed and
   customer records are never merged; the directory's linked bills and Kitty
   then count the record for the chosen customer, marked Manual link. */

const DEFAULT_CRITERIA = Object.freeze({
  q: '', branchIds: [], ownerEmpCode: '', cohort: 'all', inactivity: 'all', kittyStatus: 'all',
  callback: 'all', outcome: 'all', occasion: 'all', sort: 'name', dir: '', page: 1
});
const SEGMENT_KEYS = ['cohort', 'inactivity', 'kittyStatus', 'callback', 'outcome', 'occasion'];

const COHORT_LABELS = {
  all: 'All purchase cohorts', existing: 'Existing before this FY',
  first_observed: 'First observed this FY · new unverified', unknown: 'No observed purchase'
};
const INACTIVITY_LABELS = {
  all: 'Any purchase recency', within_3: 'Purchased within 3 months', months_3_6: 'No purchase in 3–6 months',
  months_6_12: 'No purchase in 6–12 months', months_12_plus: 'No purchase in 12+ months',
  never_purchased: 'Never purchased · complete history', history_unknown: 'Purchase history unknown'
};
const KITTY_LABELS = {
  all: 'Any Kitty status', active: 'Active Kitty', closed_only: 'Closed Kitty only',
  snapshot_only: 'Kitty history · not active', none: 'No Kitty account'
};
const CALLBACK_LABELS = {
  all: 'Any callback', overdue: 'Callback overdue', due_today: 'Callback due today',
  scheduled: 'Callback scheduled', none: 'No open callback'
};
const OUTCOME_LABELS = {
  all: 'Any last outcome', none: 'No call recorded', connected: 'Connected', interested: 'Interested', follow_up: 'Follow-up',
  no_answer: 'No answer', busy: 'Busy', switched_off: 'Switched off', wrong_number: 'Wrong number', not_interested: 'Not interested',
  issue_reported: 'Issue reported', resolved: 'Resolved', pending: 'Pending', payment_promised: 'Payment promised',
  paid_resolved: 'Paid · resolved', refused: 'Refused'
};
const OCCASION_LABELS = { all: 'Any occasion date', next_7: 'Occasion within 7 days', next_30: 'Occasion within 30 days' };
const SEGMENT_LABELS = {
  cohort: COHORT_LABELS, inactivity: INACTIVITY_LABELS, kittyStatus: KITTY_LABELS,
  callback: CALLBACK_LABELS, outcome: OUTCOME_LABELS, occasion: OCCASION_LABELS
};
const SORT_OPTIONS = [
{ value: 'name', label: 'Customer name' },
{ value: 'last_purchase', label: 'Last qualifying purchase' },
{ value: 'eligible_net', label: 'Eligible net purchase' },
{ value: 'eligible_bills', label: 'Eligible bill count' },
{ value: 'next_callback', label: 'Next callback' },
{ value: 'next_occasion', label: 'Next occasion' },
{ value: 'last_bill', label: 'Latest linked bill' },
{ value: 'gross', label: 'Linked gross purchase' },
{ value: 'bills', label: 'Linked bill count' }];

const DIRECTION_OPTIONS = [
{ value: '', label: 'Default order' },
{ value: 'asc', label: 'Ascending' },
{ value: 'desc', label: 'Descending' }];

const SOURCE_LABELS = { follow_up: 'Follow-up', scheme_calling: 'Scheme calling' };
const OCCASION_TYPE_LABELS = { birthday: 'Birthday', anniversary: 'Anniversary', birthday_and_anniversary: 'Birthday and anniversary' };
const UNLINKED_REASONS = {
  sales_only: 'sale lines without a payment document',
  ambiguous: 'payment documents name more than one customer',
  blank_customer: 'no customer ID on the payment document',
  customer_not_in_master: 'customer ID not in the customer master',
  manually_unlinked: 'unlinked by an administrator'
};
/* Do not contact (W9-02, owner decision OQ-06): shown on the customer row. */
const CONTACT_RESTRICTION_LABELS = { do_not_contact: 'Do not contact', do_not_call: 'Do not call' };

/* ─── Link review (W10-02) ─── */
/* Owner decision OQ-05 (19-Sep-2026, eighth batch U207): who may link or unlink. The server
   answers link_review_available and enforces the same list. */
const LINK_REVIEW_ROLES = ['super_admin', 'admin'];
/* OB-23 (4), owner decision 20-Sep-2026: "an admin review list of profiles
   auto-linked by mobile where the names differ clearly". It is the third record
   type of this same review screen, so an administrator reaches it exactly where
   they already correct a bill or a Kitty account. */
const IDENTITY_TYPE = 'customer_identity';
const LINK_TYPE_LABELS = { bill: 'Bills', kitty_account: 'Kitty accounts', [IDENTITY_TYPE]: 'Customer records' };
const LINK_STATE_LABELS = { open: 'Needs review', resolved: 'Corrected', all: 'All listed records' };
const LINK_REASON_LABELS = {
  bill: {
    all: 'Any reason', ambiguous: 'Documents name more than one customer', blank_customer: 'No customer ID on the documents',
    customer_not_in_master: 'Customer ID not in the customer master', source_linked: 'Linked in source · corrected'
  },
  kitty_account: { all: 'Any reason', customer_not_in_master: 'Customer ID not in the customer master', source_linked: 'Linked in source · corrected' },
  [IDENTITY_TYPE]: {
    all: 'Any reason', name_differs: 'Auto-linked by mobile, names differ clearly', source_linked: 'Auto-linked by mobile · corrected'
  }
};
/* Short forms for the "Needs review" summary line. */
const LINK_SUMMARY_LABELS = {
  ambiguous: 'ambiguous', blank_customer: 'without a customer ID', customer_not_in_master: 'with an unknown customer ID',
  name_differs: 'auto-linked by mobile with names that differ'
};
const LINK_METHOD_LABELS = {
  manual: 'Manual link', direct: 'Linked in source', unlinked: 'Unlinked by an administrator', none: 'Counts for no customer'
};
/* The same four states, said in the identity list's own words: there "direct"
   is the automatic mobile link, not a link the source system recorded. */
const IDENTITY_METHOD_LABELS = {
  manual: 'Manual link', direct: 'Linked by mobile', unlinked: 'Standing on its own · unlinked by an administrator', none: 'Not linked to any other record'
};
const DEFAULT_REVIEW = Object.freeze({ type: 'bill', state: 'open', reason: 'all', branchIds: [], q: '', page: 1 });
const DIRECTORY_VIEWS = ['customers', 'links'];
const LINK_REASON_MAX = 1000;
/* Business times are India time. */
const istStamp = (value) => value ? `${customerDate(value, true)} IST` : 'time not recorded';
/* crypto.randomUUID needs a secure context (HTTPS or localhost); over plain
   HTTP on the showroom LAN only getRandomValues exists. Both forms match the
   server's request-key pattern. */
const newRequestKey = () => {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};
/* A request key that stays the same while the payload is unchanged, so a
   retry after a lost response replays instead of writing twice. */
const requestBody = (ref, body) => {
  const signature = JSON.stringify(body);
  if (ref.current?.signature !== signature) ref.current = { signature, key: newRequestKey() };
  return { ...body, requestKey: ref.current.key };
};
const STALE_REASONS = {
  refresh_failed: 'the last bill refresh failed',
  older_than_26h: 'bills are more than 26 hours old',
  never_recorded: 'no bill refresh is recorded',
  unavailable: 'bill freshness is unavailable'
};
/* Owner decision OQ-05: the server scopes the list per role. Below full
   business every figure is labelled "Within your access", never as the whole
   business. */
const ACCESS_SCOPE_TEXT = {
  authorized_showrooms: 'customers of your showrooms',
  own_and_assigned_customers: 'customers you own or have a follow-up assigned for'
};

const options = (labels) => Object.entries(labels).map(([value, label]) => ({ value, label }));

/* Download (GAP-15, owner decision 20-Sep-2026 batch 14: "add a Download
   button so a filtered segment (Kitty status, salesperson, any on-screen
   filter) can leave the screen as a file").

   The file is built in the browser from the list route, so it carries exactly
   the rows this viewer may see, masked exactly as the screen masks them: the
   server applies the Customer 360 role scope and the contact masking before
   the rows ever reach this page, and a browser-built file inherits that. No
   new server route, no new export-policy dataset.

   Identifier columns are TEXT (owner rule U139/U215): a customer code, a
   mobile number or a Kitty account number must survive a spreadsheet, which
   would otherwise eat leading zeros or turn a 10-digit number into 9.19E+11.
   A figure the server did not send is left blank, never written as 0. */
const exportText = (value, blank = '') => value === null || value === undefined || value === '' ? blank : String(value);
const exportNumber = (value) => value === null || value === undefined || value === '' ? '' : String(value);
/* Missing counts and money read "Unavailable" (this page's convention), never
   an em dash. Measured zero stays numeric. Dates and names keep their dashes. */
const presentFigure = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const money = (value) => presentFigure(value)
  ? <span title={customerMoneyFull(value)}>{customerMoney(value)}</span>
  : 'Unavailable';
const fyLabel = (fy) => Number.isInteger(Number(fy)) && fy !== null ?
`FY ${fy}-${String((Number(fy) + 1) % 100).padStart(2, '0')}` : 'FY not recorded';
const dayCount = (days) => {
  if (days === null || days === undefined) return '';
  if (Number(days) === 0) return 'today';
  if (Number(days) === 1) return 'tomorrow';
  return `in ${customerCount(days)} days`;
};

/* One id per loaded document. A saved state from an earlier document is
   ignored only when that document was a reload of this directory. */
const newDocumentId = () => {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch {/* fall through */}
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
};
const DOCUMENT_ID = newDocumentId();
const DIRECTORY_PATH = '/crm/customers';
const reloadedDirectory = () => {
  try {
    const entry = window.performance?.getEntriesByType?.('navigation')?.[0];
    return entry?.type === 'reload' && new URL(entry.name).pathname === DIRECTORY_PATH;
  } catch {
    return false;
  }
};
const criteriaFrom = (saved) => {
  if (!saved || typeof saved !== 'object' || saved.document !== DOCUMENT_ID && reloadedDirectory()) return { ...DEFAULT_CRITERIA };
  const pick = (key, fallback) => typeof saved[key] === 'string' ? saved[key] : fallback;
  let branchIds = [];
  if (Array.isArray(saved.branchIds)) branchIds = saved.branchIds.map(String);else
  if (saved.branchId) branchIds = [String(saved.branchId)]; // pre-W4-05 saved state
  return {
    q: pick('q', ''), branchIds, ownerEmpCode: pick('ownerEmpCode', ''),
    ...Object.fromEntries(SEGMENT_KEYS.map((key) => [key, Object.hasOwn(SEGMENT_LABELS[key], saved[key]) ? saved[key] : 'all'])),
    sort: SORT_OPTIONS.some((option) => option.value === saved.sort) ? saved.sort : 'name',
    dir: ['asc', 'desc'].includes(saved.dir) ? saved.dir : '',
    page: Number.isSafeInteger(Number(saved.page)) && Number(saved.page) > 0 ? Number(saved.page) : 1
  };
};

const matchContext = (row) => {
  if (row.match_type === 'bill' && Array.isArray(row.matched_bills) && row.matched_bills.length) {
    const [first, ...rest] = row.matched_bills;
    return `Matched bill ${first.invoice_no} · ${fyLabel(first.fy)} · ${first.branch_code || 'showroom not recorded'}${rest.length ? ` · +${rest.length} more` : ''}`;
  }
  if (row.match_type === 'kitty_account' && Array.isArray(row.matched_kitty_accounts) && row.matched_kitty_accounts.length) {
    return `Matched Kitty account ${row.matched_kitty_accounts[0].scheme_account_no}`;
  }
  if (row.match_type === 'customer_code') return `Matched customer ID ${row.customer_id}`;
  if (row.match_type === 'mobile') return 'Matched mobile · last 10 digits';
  if (row.match_type === 'email') return 'Matched email';
  return null;
};
const sharedMobileText = (count) => Number(count) > 0 ?
`Mobile shared with ${customerCount(count)} other record${Number(count) === 1 ? '' : 's'} · not merged` : null;

function DataCoverage({ branchIds }) {
  const [page, setPage] = useState(1);
  const scopeKey = branchIds.join(',');
  const coverageQ = useApiQuery(['crm', 'customer-coverage', scopeKey],
  ({ signal }) => crmApi.customerCoverage({ branchIds }, { signal }), { staleTime: 60_000 });
  useEffect(() => {setPage(1);}, [scopeKey]);
  const data = coverageQ.data;
  const rows = data?.showrooms || [];
  const count = (value) => presentFigure(value) ? customerCount(value) : 'Unavailable';
  const facts = [
  ['customers', 'Customer records'], ['bills_direct', 'Bills linked to one customer'], ['bills_ambiguous', 'Ambiguous bills · excluded'],
  ['bills_blank_customer', 'Bills without a customer ID'], ['bills_unknown_customer', 'Bills with an unknown customer ID'],
  ['sales_only_bills', 'Sale bills without payment documents'], ['kitty_accounts_unmatched', 'Kitty accounts without a customer record'],
  ['scheme_tasks_unmatched', 'Scheme tasks without a customer record'],
  /* U205 (C360-06): current manual link corrections, per showroom. */
  ['bills_manually_linked', 'Bills manually linked'], ['bills_manually_unlinked', 'Bills manually unlinked'],
  ['kitty_manually_linked', 'Kitty accounts manually linked'], ['kitty_manually_unlinked', 'Kitty accounts manually unlinked']];

  const columns = [
  { key: 'code', label: 'Showroom', render: (row) => <span title={row.name}>{row.code}</span> },
  ...facts.map(([key, label]) => ({ key, label, align: 'right', render: (row) => count(row[key]) }))];

  const failed = Object.entries(data?.sections || {}).filter(([, state]) => state === 'failed').map(([name]) => name.replaceAll('_', ' '));
  const sync = data?.crm_sync;
  return (
    <div className="customer360-detail">
            {data &&
      <dl className="customer360-facts">
                    {facts.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{count(data.totals?.[key])}</dd></div>)}
                </dl>
      }
            {failed.length > 0 && <p role="alert" className="customer360-note">Some counts could not load ({failed.join(', ')}). They show as unavailable, not zero.</p>}
            {data?.sections?.manual_links === 'storage_not_configured' && <p role="status" className="customer360-note">
                Manual link corrections are not set up on this server, so their counts show as unavailable, not zero.
            </p>}
                        {coverageQ.loading && !coverageQ.error && !data ? <SkeletonRows count={4} /> : null}
            {coverageQ.error && !data ?
      <Banner tone="danger" title="Link coverage could not load" body="Try again."
      action={<Button label="Retry" variant="ghost" onClick={() => coverageQ.refetch()} />} /> :
      null}
            {!coverageQ.loading && data && !rows.length ?
      <EmptyState title="No active showrooms" body="Active roster showrooms appear here, including those with no records yet." /> :
      null}
            {rows.length > 0 ?
      <>
                    <RecordList items={directoryRecordItems(
          rows.slice((page - 1) * PAGINATION_PAGE_SIZE, page * PAGINATION_PAGE_SIZE),
          columns,
          (row) => row.branch_id
        )} />
                    <Pager
          page={page}
          pages={Math.ceil(rows.length / PAGINATION_PAGE_SIZE) || 0}
          records={rows.length}
          onGo={setPage} />
        
                </> :
      null}
            {data &&
      <p className="customer360-note">
                    Observed counts as of {customerDate(data.as_of, true)} IST · bills as of {data.bills_as_of ? `${customerDate(data.bills_as_of, true)} IST` : 'not recorded'}.
                    {' '}Kitty accounts without a showroom: {data.unbranched_kitty_accounts === null ? 'unavailable' : data.unbranched_kitty_accounts.length ?
        data.unbranched_kitty_accounts.map((row) => `${row.branch_code} (${presentFigure(row.accounts) ? customerCount(row.accounts) : 'Unavailable'})`).join(', ') : 'none'}.
                    {' '}Latest customer sync: {sync === null || sync === undefined ? 'unavailable' : sync.status === 'never_recorded' ?
        'none recorded' : `${customerDate(sync.started_at, true)} IST · ${presentFigure(sync.skipped) ? customerCount(sync.skipped) : 'Unavailable'} source rows skipped across the whole sync`}.
                </p>
      }
        </div>);

}

/* Layout from runtime tokens only (Customer360.css has no tab-strip class). */
const PANEL = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 'var(--section-gap)', minWidth: 0 };

const STATUS_CHIP_COLOR = { 'is-warn': 'var(--warning)', 'is-bad': 'var(--danger)' };
const StatusChip = ({ tone, title, children }) =>
<span className="ax-list-meta" style={STATUS_CHIP_COLOR[tone] ? { color: STATUS_CHIP_COLOR[tone] } : undefined} title={title}>{children}</span>;


/* Arrow keys, Home and End move the single tab stop and select the tab. */
function TabStrip({ label, tabs, value, onChange }) {
  const refs = useRef([]);
  const current = tabs.findIndex((tab) => tab.value === value);
  const onKeyDown = (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    let next = null;
    if (event.key === 'Home') next = 0;else
    if (event.key === 'End') next = tabs.length - 1;else
    if (step) next = (Math.max(current, 0) + step + tabs.length) % tabs.length;
    if (next === null) return;
    event.preventDefault();
    onChange(tabs[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="crx-tabstrip" onKeyDown={onKeyDown}>
            {tabs.map((tab, index) => {
        const selected = tab.value === value;
        return <span key={tab.value}><Button ref={(node) => {refs.current[index] = node;}} label={

          tab.label} role="tab" id={tab.id} aria-controls={tab.panelId} aria-selected={selected} tabIndex={selected ? 0 : -1} variant={selected ? 'primary' : 'secondary'} onClick={() => onChange(tab.value)} /></span>;

      })}
        </div>);

}

const customerText = (customer) => customer ?
`${customer.customer_name || 'Customer'} · ID ${customer.customer_id || customer.unique_customer_id}` : null;
const recordTitle = (row) => {
  if (row.entity_type === 'bill') return `Invoice ${row.invoice_no}`;
  /* An identity row IS a showroom customer record, so it is named by its own
     customer ID, never by a Kitty account number it does not have. */
  if (row.entity_type === IDENTITY_TYPE) return `Customer ID ${row.source_customer?.customer_id || row.entity_key}`;
  return `Kitty A/C ${row.scheme_account_no}`;
};
const recordMeta = (row) => {
  if (row.entity_type === 'bill') {
    return `${fyLabel(row.fy_year)} · ${row.branch_code || 'Showroom not recorded'} · ${row.bill_first_date ? customerDate(row.bill_first_date) : 'date not recorded'}`;
  }
  if (row.entity_type === IDENTITY_TYPE) {
    return `${row.branch_code || 'Showroom not recorded'} · created ${row.source_customer?.created_date ? customerDate(row.source_customer.created_date) : 'date not recorded'}`;
  }
  return `Group ${row.scheme_group_id || 'not set'} · ${row.branch_code || 'Showroom not recorded'} · opened ${row.enrollment_date ? customerDate(row.enrollment_date) : 'date not recorded'}`;
};
const reasonText = (row) => LINK_REASON_LABELS[row.entity_type]?.[row.reason] || customerStatus(row.reason);
const methodText = (row) => row.entity_type === IDENTITY_TYPE ?
IDENTITY_METHOD_LABELS[row.current?.link_method] || 'Not recorded' :
LINK_METHOD_LABELS[row.current?.link_method] || 'Not recorded';
/* How many records the mobile groups. NULL means the figure does not exist for
   this row (a corrected record has left the automatic group), never zero. */
const groupRecordsText = (row) => row.group_records === null || row.group_records === undefined ?
'Not in an automatic group' : `${customerCount(row.group_records)} record${Number(row.group_records) === 1 ? '' : 's'} on this mobile`;
const candidatesText = (row) => {
  if (row.candidates === null || row.candidates === undefined) return 'Unavailable';
  if (!row.candidates.length) return 'No customer ID recorded';
  return row.candidates.map((candidate) => `${candidate.customer_id}${candidate.in_master ?
  ` · ${candidate.customer_name || 'Customer'}` : ' · not in the customer master'}`).join('; ');
};

/* History of one record: every link and unlink, newest first. */
function LinkHistory({ record }) {
  const [page, setPage] = useState(1);
  const historyQ = useApiQuery(['crm', 'link-history', record.entity_type, record.entity_key, page],
  ({ signal }) => crmApi.customerLinkHistory({ type: record.entity_type, key: record.entity_key, page }, { signal }));
  const data = historyQ.data;
  if (historyQ.loading && !historyQ.error) return <SkeletonRows count={3} />;
  if (historyQ.error) {
    return (
      <Banner
        tone="danger"
        title="The change history could not load"
        action={<Button label="Retry history" variant="ghost" onClick={() => historyQ.refetch()} />} />);


  }
  if (!data?.total) return <EmptyState title="No manual change yet" body="The record follows its source link." />;
  return (
    <div className="customer360-cell">
            <RecordList
        items={(data.rows || []).map((event) => ({
          id: String(event.id),
          title: event.action === 'link' ?
          `Linked to ${customerText(event.customer) || 'a customer'}` :
          'Unlinked',
          meta: `${event.actor_name || 'Name not recorded'} · ${istStamp(event.created_at)}`,
          facts: [
          {
            k: 'Was',
            v: LINK_METHOD_LABELS[event.previous?.link_method === 'none' ? 'none' : event.previous?.link_method] || 'not recorded'
          },
          ...(event.previous?.customer ?
          [{ k: 'Previous customer', v: customerText(event.previous.customer) }] :
          []),
          { k: 'Reason', v: event.reason }]

        }))} />
      
            {data.pages > 1 ?
      <Pager
        page={page}
        pages={data.pages}
        records={data.total}
        onGo={setPage} /> :

      null}
        </div>);

}

/* Link or unlink one record. A reason is required; the change is audited and
   reversible, and nothing is written to the source rows. */
function LinkDrawer({ record, mode, policyLabel, onClose, onSaved }) {
  const formId = useId();
  const keyRef = useRef(null);
  const [customerId, setCustomerId] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const linking = mode === 'link';
  const dirty = Boolean(reason.trim() || customerId);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), search ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [search]);
  /* A bill and a Kitty account link only inside their own showroom (OQ-05);
     an identity link is cross-showroom by definition (OB-23), so its lookup
     must not be filtered to one branch. The server enforces the same split
     (SAME_SHOWROOM_ENTITY_TYPES in crmLinkOverrides.service.js). */
  const identityRecord = record.entity_type === IDENTITY_TYPE;
  const lookupQ = useApiQuery(['crm', 'link-customer-lookup', identityRecord ? 'all' : record.branch_id, query],
  ({ signal }) => crmApi.customers({ q: query, ...(identityRecord ? {} : { branchIds: [String(record.branch_id)] }), page: 1 }, { signal }),
  { enabled: linking && query.length >= 2 });
  const current = record.current?.customer?.unique_customer_id || null;
  const choices = useMemo(() => {
    const seen = new Map();
    const add = (key, label) => {if (key && !seen.has(key)) seen.set(key, label);};
    for (const candidate of record.candidates || []) {
      if (candidate.in_master) add(candidate.unique_customer_id, `${candidate.customer_name || 'Customer'} · ID ${candidate.customer_id} · on the documents`);
    }
    for (const row of lookupQ.data?.rows || []) {
      add(row.unique_customer_id, `${row.customer_name || 'Customer'} · ID ${row.customer_id}${row.mobile ? ` · ${row.mobile}` : ''}`);
    }
    return [...seen.entries()].map(([value, label]) => ({
      value, label: value === current ? `${label} · counts here now` : label, disabled: value === current
    }));
  }, [record.candidates, lookupQ.data, current]);

  const submit = async () => {
    const problems = {};
    if (linking && !customerId) problems.customerId = 'Choose the customer this record belongs to.';
    if (!reason.trim()) problems.reason = 'Enter why this correction is right.';
    setFieldErrors(problems);
    if (Object.keys(problems).length) {setError('');return;}
    setSaving(true);setError('');
    try {
      const body = requestBody(keyRef, {
        entityType: record.entity_type, entityKey: record.entity_key, action: mode,
        ...(linking ? { customerId } : {}), reason: reason.trim()
      });
      const saved = await crmApi.changeCustomerLink(body);
      toast.success(linking ?
      `${recordTitle(record)} linked · audited${saved.replayed ? ' (already saved)' : ''}` :
      `${recordTitle(record)} unlinked · audited${saved.replayed ? ' (already saved)' : ''}`);
      await onSaved();
    } catch (problem) {
      const field = problem?.response?.data?.field;
      const message = getApiErrorMessage(problem, 'The correction could not be saved. Your entries are kept.');
      if (field === 'customerId' || field === 'reason') setFieldErrors({ [field]: message });else
      setError(message);
    } finally {
      setSaving(false);
    }
  };

  const entity = record.entity_type === 'bill' ? 'bill' : identityRecord ? 'customer record' : 'Kitty account';
  return (
    <Drawer open title={linking ? `Link ${recordTitle(record)}` : `Unlink ${recordTitle(record)}`}
    sub={`${recordMeta(record)} · audited and reversible`} onClose={onClose}
    width="var(--drawer-w-responsive)" isDirty={dirty} busy={saving}
    discardTitle="Discard This Correction?" discardMessage="The customer and reason you entered will be discarded." discardConfirmLabel="Discard"
    footer={({ requestClose }) =>
    <div className="customer360-form-actions">
                    <Button label="Cancel" variant="secondary" onClick={requestClose} disabled={saving} />
                    <Button label={linking ? `Link ${entity}` : `Unlink ${entity}`} type="submit" form={formId} variant={linking ? 'primary' : 'danger'} disabled={saving} />

      
                </div>
    }>
            <form id={formId} className="customer360-form" onSubmit={(event) => {event.preventDefault();submit();}} noValidate>
                <dl className="customer360-facts">
                    <div><dt>Why listed</dt><dd>{reasonText(record)}</dd></div>
                    <div><dt>Counts for now</dt><dd>{methodText(record)}{record.current?.customer && !identityRecord ? ` · ${customerText(record.current.customer)}` : ''}</dd></div>
                    {record.entity_type === 'bill' ?
          <div><dt>Customer IDs on the documents</dt><dd>{candidatesText(record)}</dd></div> :
          <div><dt>Source customer</dt><dd>{`ID ${record.source_customer?.customer_id || 'not recorded'} · ${record.source_customer?.customer_name || 'name not recorded'}`}</dd></div>}
                    {identityRecord && <div><dt>Mobile group</dt><dd>{groupRecordsText(record)}</dd></div>}
                    {record.entity_type === 'bill' && <div><dt>Net amount</dt><dd>{money(record.net_amt)}</dd></div>}
                </dl>
                {linking &&
        <>
                        <TextField label={identityRecord ? 'Find the customer record this one belongs with' : 'Find a customer of this showroom'} value={search} onChange={setSearch} disabled={saving}
          placeholder="Name, customer ID or phone"
          help={identityRecord ?
          'Any showroom: one person has one customer ID per showroom, and linking across showrooms is what this correction is for. A record cannot be linked to itself.' :
          `Only customers of ${record.branch_code || 'this showroom'} can be chosen. Customer IDs are per showroom.`}
          suffix={search ? <Button label="×" variant="ghost" onClick={() => setSearch('')} /> : undefined} />
                        {lookupQ.error && <p role="alert" className="customer360-note">Customer search could not load. <Button label="Retry search" variant="ghost" onClick={() => lookupQ.refetch()} /></p>}
                        <SelectField label="Link to customer" value={customerId} onChange={(value) => {setCustomerId(value || '');setFieldErrors((old) => ({ ...old, customerId: undefined }));}}
          options={choices} disabled={saving} error={fieldErrors.customerId}
          placeholder={choices.length ? 'Choose the customer record' : 'Search for the customer above'} />
                    </>
        }
                <TextField multiline label="Reason for this correction" value={reason} onChange={(value) => {setReason(value);setFieldErrors((old) => ({ ...old, reason: undefined }));}}
        maxLength={LINK_REASON_MAX} required disabled={saving} error={fieldErrors.reason}
        help={`Required, up to ${LINK_REASON_MAX} characters. It is kept with the change.`} />
                <p className="customer360-note">
                    {identityRecord ?
          linking ?
          'This customer record then reads as the same person as the chosen record, marked Manual link, whatever the mobile numbers say. ' :
          'This customer record then stands on its own, whatever the mobile number says, and leaves the profile it was automatically linked into. ' :
          linking ?
          `The ${entity} then counts for the chosen customer, marked Manual link. ` :
          `The ${entity} then counts for no customer until it is linked again. `}
                    Source bills, payment documents and Kitty records are not changed, and no customer record is merged. Both this change and any later reversal stay in the history.
                </p>
                {policyLabel && <p className="customer360-note"><strong>Link policy</strong> · {policyLabel}</p>}
                {error && <p className="customer360-error" role="alert">{error}</p>}
                <Section title="Change history" sub="Every link and unlink of this record" defaultOpen={false}>
                    <LinkHistory record={record} />
                </Section>
            </form>
        </Drawer>);

}

/* The review queue: records the source cannot tie to one customer record,
   and every record already corrected. Fixed 15 per page, active showrooms. */
function LinkReview({ showrooms, profileState, initialQuery, active = true }) {
  const queryClient = useQueryClient();
  const searchRef = useRef(null);
  const [filters, setFilters] = useState(() => ({ ...DEFAULT_REVIEW, q: initialQuery || '' }));
  const [search, setSearch] = useState(initialQuery || '');
  const [drawer, setDrawer] = useState(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = search.trim();
      setFilters((old) => old.q === next ? old : { ...old, q: next, page: 1 });
    }, search ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [search]);
  const update = (patch) => setFilters((old) => ({ ...old, ...patch, page: patch.page ?? 1 }));
  const reviewQ = useApiQuery(['crm', 'link-review', filters], ({ signal }) => crmApi.customerLinkReview(filters, { signal }).catch((problem) => {
    if (problem?.response?.status === 503 && problem.response.data?.code === 'link_overrides_not_configured') return { not_configured: true };
    throw problem;
  }), { staleTime: 0 });
  const data = reviewQ.data;
  const notConfigured = data?.not_configured === true;
  const reasons = LINK_REASON_LABELS[filters.type];
  const bill = filters.type === 'bill';
  const identity = filters.type === IDENTITY_TYPE;

  const chips = [
  filters.type !== 'bill' && { key: 'type', label: LINK_TYPE_LABELS[filters.type], onRemove: () => update({ type: 'bill', reason: 'all' }) },
  filters.state !== 'open' && { key: 'state', label: LINK_STATE_LABELS[filters.state], onRemove: () => update({ state: 'open' }) },
  filters.reason !== 'all' && { key: 'reason', label: reasons[filters.reason], onRemove: () => update({ reason: 'all' }) },
  filters.branchIds.length > 0 && { key: 'branchIds', label: filters.branchIds.length === 1 ?
    showrooms.find((row) => String(row.branch_id) === filters.branchIds[0])?.code || '1 showroom' : `${filters.branchIds.length} showrooms`,
    onRemove: () => update({ branchIds: [] }) },
  filters.q && { key: 'q', label: 'Search applied', onRemove: () => {setSearch('');update({ q: '' });} }].
  filter(Boolean);
  const reset = () => {setSearch('');setFilters({ ...DEFAULT_REVIEW });};

  const saved = async () => {
    setDrawer(null);
    await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['crm', 'link-review'] }),
    queryClient.invalidateQueries({ queryKey: ['crm', 'link-history'] }),
    queryClient.invalidateQueries({ queryKey: ['crm', 'customer-directory'] }),
    queryClient.invalidateQueries({ queryKey: ['crm', 'customer-records'] })]
    );
  };

  const summary = data?.summary;
  const summaryText = summary ?
  `Needs review: ${Object.entries(summary.open || {}).
  map(([reason, count]) => `${presentFigure(count) ? customerCount(count) : 'Unavailable'} ${LINK_SUMMARY_LABELS[reason] || customerStatus(reason)}`).join(' · ')}` +
  ` · Corrected: ${presentFigure(summary.resolved_total) ? customerCount(summary.resolved_total) : 'Unavailable'}.` :
  null;
  const currentCell = (row) =>
  <div className="customer360-cell">
            <span>
                {row.current?.link_method === 'manual' && <StatusChip tone="is-warn">Manual link</StatusChip>}
                {row.current?.link_method === 'unlinked' && <StatusChip tone="is-bad">Unlinked</StatusChip>}
                {!['manual', 'unlinked'].includes(row.current?.link_method) && methodText(row)}
            </span>
            {row.current?.customer && !identity &&
    <Link className="customer360-link" to={`/crm/customer/${row.current.customer.unique_customer_id}`} state={profileState}>
                    {customerText(row.current.customer)}
                </Link>
    }
            {row.override && <small>By {row.override.actor_name || 'name not recorded'} · {istStamp(row.override.created_at)}</small>}
        </div>;

  const recordCell = (row) =>
  <div className="customer360-cell">
            <span>{recordTitle(row)}</span>
            <small>{recordMeta(row)}</small>
            {bill && <small>{presentFigure(row.net_amt) ? <>Net {money(row.net_amt)}</> : 'Unavailable'}</small>}
        </div>;

  /* OB-23 (4): the auto-linked-by-mobile list. A LIST ONLY - nothing is ever
     split automatically, because a married name, an initial or a different
     spelling is not proof of two people. */
  const identityColumns = [
  { key: 'entity_key', label: 'Customer Record', render: recordCell },
  { key: 'source_customer', label: 'Name On This Record', render: (row) =>
    <div className="customer360-cell">
                <span>{row.source_customer?.customer_name || 'Name not recorded'}</span>
                <small>{row.source_customer?.mobile ? `Mobile ${row.source_customer.mobile}` : 'Mobile not recorded'}</small>
                <small>{groupRecordsText(row)}</small>
            </div>
  },
  { key: 'reason', label: 'Why Listed', render: (row) => reasonText(row) },
  { key: 'current', label: 'Counts For Now', render: currentCell }];

  const columns = identity ? identityColumns : bill ? [
  { key: 'invoice_no', label: 'Bill', render: recordCell },
  { key: 'reason', label: 'Why Listed', render: (row) => reasonText(row) },
  { key: 'candidates', label: 'Customer IDs on Documents', render: (row) => <span className="customer360-remark">{candidatesText(row)}</span> },
  { key: 'current', label: 'Counts For Now', render: currentCell }] :
  [
  { key: 'scheme_account_no', label: 'Kitty Account', render: recordCell },
  { key: 'source_customer', label: 'Source Customer', render: (row) =>
    <div className="customer360-cell">
                <span>ID {row.source_customer?.customer_id || 'not recorded'} · {row.source_customer?.customer_name || 'Name not recorded'}</span>
                <small>{row.source_customer?.in_master ? 'In the customer master' : 'Not in the customer master'}{row.source_customer?.mobile ? ` · ${row.source_customer.mobile}` : ''}</small>
            </div>
  },
  { key: 'reason', label: 'Why Listed', render: (row) => reasonText(row) },
  { key: 'current', label: 'Counts For Now', render: currentCell }];

  const actions = (row) =>
  <>
            <Button label={

    row.current?.link_method === 'manual' ? 'Relink' : 'Link'} size="sm" onClick={() => setDrawer({ record: row, mode: 'link' })} />
    
            {['direct', 'manual'].includes(row.current?.link_method) && <Button label="Unlink"
    size="sm" variant="secondary" onClick={() => setDrawer({ record: row, mode: 'unlink' })} />
    }
        </>;


  return (
    <>
            {/* Only the open tab's Tools is mounted: on a phone the first
                mounted Tools owns the floating Filters button, so a hidden
                tab's bar left a second Filters control that opened the other
                tab's filters. Its values live in this component. */}
            {active && <Tools
        search={search}
        onSearch={(value) => {setSearch(value);update({ q: value.trim() });}}
        searchPlaceholder={identity ? 'Customer ID, showroom/ID or mobile' : bill ? 'Exact invoice number or bill reference' : 'Exact Kitty account number'}
        searchLabel="Find record"
        filters={[
        {
          type: 'select',
          key: 'type',
          label: 'Record type',
          value: filters.type,
          options: options(LINK_TYPE_LABELS),
          onChange: (value) => update({ type: value || 'bill', reason: 'all' })
        },
        {
          type: 'select',
          key: 'state',
          label: 'Review state',
          value: filters.state,
          options: options(LINK_STATE_LABELS),
          onChange: (value) => update({ state: value || 'open' })
        },
        {
          type: 'select',
          key: 'reason',
          label: 'Why listed',
          value: filters.reason,
          options: options(reasons),
          onChange: (value) => update({ reason: value || 'all' })
        },
        {
          type: 'multi',
          key: 'showrooms',
          label: 'Showrooms',
          values: filters.branchIds,
          options: showrooms.map((row) => ({ value: String(row.branch_id), label: `${row.code} · ${row.name}` })),
          placeholder: 'All active showrooms',
          onChange: (value) => update({ branchIds: (value || []).map(String) })
        }]
        }
        actions={<Button label="Refresh" variant="secondary" onClick={() => reviewQ.refetch()} />}
      />}
      
            <div>
                {summaryText && !notConfigured && <p className="customer360-note" role="status"><strong>{summaryText}</strong></p>}
                <p className="customer360-note" role="note">
                    <strong>Link policy</strong> · {data?.policy?.label || 'Super admins and admins may link or unlink. Every change is audited and reversible; customer records are never merged.'}
                    {' '}{identity ?
          'A customer record may be linked to a record of ANY showroom: one person has one customer ID per showroom, and that is what this list corrects.' :
          'A record links only to a customer of its own showroom.'}
                </p>
                {identity && data && !notConfigured &&
        <p className="customer360-note">
                        Listed only when two records share one real mobile AND their names differ clearly - neither name contains the other.
                        {' '}Nothing is split automatically: a married name, an initial or a different spelling is not proof of two people.
                        {' '}Placeholder numbers never group anyone. Active showrooms only.
                    </p>
        }
                {bill && data && !notConfigured &&
        <p className="customer360-note">
                        Bills as of {data.bills_as_of ? istStamp(data.bills_as_of) : 'not recorded'}{data.stale ? ` · may be out of date: ${STALE_REASONS[data.stale_reason] || 'freshness unknown'}` : ''}.
                        {' '}Only bills with a payment document can be linked. Active showrooms only.
                    </p>
        }
            </div>
            {notConfigured &&
      <p className="customer360-note" role="alert">
                    Link corrections are not configured on this database yet. Ask an administrator to apply the approved link override migration; until then every screen shows source links only.
                </p>
      }
            {bill && data?.sections?.candidates === 'failed' &&
      <p className="customer360-note" role="alert">Customer IDs on the documents could not load; they show as unavailable. <Button label="Retry" variant="ghost" onClick={() => reviewQ.refetch()} /></p>
      }
            {reviewQ.backgroundError && <p role="status" className="customer360-note">Refresh failed. Previously loaded records remain visible.</p>}
                        {reviewQ.loading && !reviewQ.error && !data ? <SkeletonRows count={6} /> : null}
            {reviewQ.error && !data ?
      <Banner tone="danger" title="Link review could not load" body="Try again."
      action={<Button label="Retry" variant="ghost" onClick={() => reviewQ.refetch()} />} /> :
      null}
            {notConfigured ?
      <EmptyState title="Link corrections not configured" body="Source links still apply everywhere." /> :
      null}
            {!notConfigured && !reviewQ.loading && data && !(data?.rows || []).length ?
      <EmptyState
        title={chips.length ? 'No matching records' : 'Nothing to review'}
        body={chips.length ? 'Try other filters or clear them.' :
        identity ? 'No two customer records of the active showrooms share a mobile under clearly different names.' :
        'Every bill and Kitty account of the active showrooms links to one customer record.'}
        action={chips.length ? <Button label="Clear filters" variant="outline" onClick={reset} /> : undefined} /> :

      null}
            {!notConfigured && (data?.rows || []).length > 0 ?
      <>
                    <RecordList
          items={directoryRecordItems(
            data.rows,
            columns,
            (row) => `${row.entity_type}:${row.entity_key}`,
            (row) => actions(row)
          )} />
        
                    <Pager
          page={data?.page || filters.page}
          pages={data?.pages || 0}
          records={data?.total || 0}
          onGo={(next) => setFilters((old) => ({ ...old, page: next }))} />
        
                </> :
      null}
            {drawer &&
      <LinkDrawer key={`${drawer.record.entity_key}:${drawer.mode}`} record={drawer.record} mode={drawer.mode}
      policyLabel={data?.policy?.label} onClose={() => setDrawer(null)} onSaved={saved} />
      }
        </>);

}

export default function CustomerDirectory() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [initialCriteria] = useState(() => criteriaFrom(location.state?.customerDirectory));
  const searchRef = useRef(null);
  const [criteria, setCriteria] = useState(initialCriteria);
  const [search, setSearch] = useState(initialCriteria.q);
  const [composing, setComposing] = useState(false);
  /* Tab: Customers, or Link review for the roles that may correct links.
     Kept in this page's history entry with the criteria. */
  const [view, setView] = useState(() => {
    const saved = location.state?.customerDirectory;
    return saved?.view === 'links' && !(saved.document !== DOCUMENT_ID && reloadedDirectory()) ? 'links' : 'customers';
  });
  /* The review mounts on first open and then stays mounted, keeping its
     filters; "Review links" from an unlinked-bill notice remounts it with
     that invoice as the search. */
  const [review, setReview] = useState({ key: 0, query: '' });
  const [reviewOpened, setReviewOpened] = useState(view === 'links');
  /* One download sequence at a time (GAP-15). */
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false);
    const update = (patch) => setCriteria((old) => ({ ...old, ...patch, page: patch.page ?? 1 }));

  useEffect(() => {
    if (composing) return undefined;
    const timer = window.setTimeout(() => {
      const next = search.trim();
      setCriteria((old) => old.q === next ? old : { ...old, q: next, page: 1 });
    }, search ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [search, composing]);

  const optionsQ = useApiQuery(['crm', 'customer-options'], ({ signal }) => crmApi.customerOptions({ signal }));
  const listQ = useApiQuery(['crm', 'customer-directory', criteria],
  ({ signal }) => crmApi.customers(criteria, { signal }), { staleTime: 0 });
  const result = listQ.data;
  const shownPage = result?.page || criteria.page;

  /* Write the applied criteria into this page's own history entry. */
  const savedState = useMemo(() => ({ ...criteria, page: shownPage, document: DOCUMENT_ID, view }), [criteria, shownPage, view]);
  useEffect(() => {
    const current = location.state?.customerDirectory;
    if (current && JSON.stringify(current) === JSON.stringify(savedState)) return;
    navigate(`${location.pathname}${location.search}${location.hash}`,
    { replace: true, state: { ...(location.state || {}), customerDirectory: savedState } });
  }, [savedState, location.state, location.pathname, location.search, location.hash, navigate]);

  const profileState = { customerDirectory: savedState };
  const profilePath = (row) => `/crm/customer/${row.unique_customer_id}`;
  const profileLink = (row) =>
  <Link className="customer360-link" to={profilePath(row)} state={profileState}>
            {row.customer_name || `Customer ${row.customer_id}`}
        </Link>;


  const showrooms = optionsQ.data?.showrooms || [];
  const owners = optionsQ.data?.owners;
  const ownerLabel = (code) => {
    if (code === 'unassigned') return 'No relationship owner';
    const found = (owners || []).find((row) => String(row.rso_emp_code) === String(code));
    return found ? `${found.rso_name || 'RSO'} · ${found.rso_emp_code}` : `RSO ${code}`;
  };
  const showroomCode = (id) => showrooms.find((row) => String(row.branch_id) === String(id))?.code;
  const cohortFrom = optionsQ.data?.cohort_period?.from || result?.cohort_period?.from;
  const cohortLabels = cohortFrom ? {
    ...COHORT_LABELS,
    existing: `Existing before ${customerDate(cohortFrom)}`,
    first_observed: `First observed since ${customerDate(cohortFrom)} · new unverified`
  } : COHORT_LABELS;

  const chips = [
  criteria.q && { key: 'q', label: 'Search applied', onRemove: () => {setSearch('');update({ q: '' });} },
  criteria.branchIds.length > 0 && {
    key: 'branchIds',
    label: criteria.branchIds.length === 1 ? showroomCode(criteria.branchIds[0]) || '1 showroom' : `${criteria.branchIds.length} showrooms`,
    onRemove: () => update({ branchIds: [] })
  },
  criteria.ownerEmpCode && { key: 'ownerEmpCode', label: ownerLabel(criteria.ownerEmpCode), onRemove: () => update({ ownerEmpCode: '' }) },
  ...SEGMENT_KEYS.map((key) => criteria[key] !== 'all' && {
    key, label: (key === 'cohort' ? cohortLabels : SEGMENT_LABELS[key])[criteria[key]], onRemove: () => update({ [key]: 'all' })
  })].
  filter(Boolean);
  const sortChanged = criteria.sort !== 'name' || criteria.dir !== '';
  const reset = () => {setSearch('');setCriteria({ ...DEFAULT_CRITERIA });};

  const sections = result?.sections || {};
  const purchaseFailed = sections.purchase_history === 'failed';
  const callbacksPartial = result?.callback_source === 'storage_not_configured';
  const callsPartial = sections.last_outcome === 'storage_not_configured';
  const exactRow = result?.exact_match_count === 1 && result.page === 1 && result.rows?.[0]?.match_rank === 0 ? result.rows[0] : null;
  const unlinked = result?.unlinked_bill_matches;
  const scopeText = result?.access_scope && result.access_scope !== 'full_business' ?
  ACCESS_SCOPE_TEXT[result.access_scope] || customerStatus(result.access_scope) : null;
  const contactMasked = result?.contact_masked === true;
  /* Link coverage is CEO-only analytics: the server says whether this viewer may read it. */
  const coverageAvailable = result ?
  result.coverage_available ?? (result.access_scope === 'full_business' && user?.role === 'super_admin') :
  false;
  /* Link review (W10-02): the server says whether this viewer may correct links. */
  const linkReviewAvailable = result?.link_review_available ?? LINK_REVIEW_ROLES.includes(user?.role);
  const linkOverridesMissing = result?.link_overrides === 'storage_not_configured';
  const activeView = linkReviewAvailable && DIRECTORY_VIEWS.includes(view) ? view : 'customers';
  const chooseView = (next) => {
    setView(next);
    if (next === 'links') setReviewOpened(true);
  };
  const openLinkReview = (query) => {
    setReview((old) => ({ key: old.key + 1, query: query || '' }));
    setReviewOpened(true);
    setView('links');
  };
  const contactChip = (row) => row.contact_restriction?.restricted ?
  <StatusChip tone="is-bad" title={row.contact_restriction.reason || undefined}>
            {CONTACT_RESTRICTION_LABELS[row.contact_restriction.restriction] || 'Do not contact'}
        </StatusChip> :
  null;
  const manualBillsText = (row) => Number(row.manual_bill_count) > 0 ?
  `incl. ${customerCount(row.manual_bill_count)} manual link${Number(row.manual_bill_count) === 1 ? '' : 's'}` : null;
  /* OB-02 (owner, 20-Sep-2026): the linked-bill COUNT is the value staff read
     first, so it leads with its unit ("12 bills") and the amount sits under it
     as a muted caption. A customer with no linked bill has no count: the row
     reads "No linked bill", never "0 bills". Both figures already travel in the
     directory page payload (bill_count, net_value from the `linked` CTE), so
     this is a render change only — no extra query per row. */
  const linkedBillsCount = (row) => {
    const count = Number(row.bill_count);
    /* The page SELECT sends COALESCE(l.bill_count, 0), so a customer with no
       linked bill arrives as 0, not as null. Zero is NOT a count to print
       here: "0 bills · ₹0" beside the sub-line "No linked bill" is three
       statements of the same fact, two of them in the shape of figures.
       Zero and absent both mean "no linked bill". */
    if (!Number.isFinite(count) || count <= 0) return null;
    return `${customerCount(count)} bill${count === 1 ? '' : 's'}`;
  };

  const eligibleCell = (row) => {
    if (purchaseFailed) return 'Unavailable';
    const hasBills = presentFigure(row.eligible_bill_count);
    const hasNet = presentFigure(row.eligible_net);
    /* Both sides missing → one bare "Unavailable", never "Unavailable · Unavailable"
       and never "— eligible" / "Unavailable eligible". A present count keeps the
       word "eligible"; a missing count does not glue that word on. */
    const figure = !hasBills && !hasNet
      ? 'Unavailable'
      : <>{hasBills ? `${customerCount(row.eligible_bill_count)} eligible` : 'Unavailable'} · {money(row.eligible_net)}</>;
    return (
      <div className="customer360-cell">
                <span>{figure}</span>
                <small>{row.last_qualifying_purchase ? `Last ${customerDate(row.last_qualifying_purchase)}` : 'No qualifying purchase observed'}</small>
            </div>);

  };
  const inactivityText = (row) => purchaseFailed ? 'Unavailable' : INACTIVITY_LABELS[row.inactivity_bucket] || 'Unavailable';
  const callbackText = (row) => {
    if (!row.callback_state || row.callback_state === 'none') return callbacksPartial ? 'No scheme callback · follow-ups unavailable' : 'No open callback';
    const when = row.next_callback_source === 'scheme_calling' ?
    `${customerDate(row.next_scheme_callback_date)} · date only` :
    `${customerDate(row.next_callback_at, true)} IST`;
    return `${CALLBACK_LABELS[row.callback_state]?.replace('Callback ', '') || customerStatus(row.callback_state)} · ${when}`;
  };
  const callbackCell = (row) =>
  <div className="customer360-cell">
            <span>{callbackText(row)}</span>
            {row.next_callback_source && <small>{SOURCE_LABELS[row.next_callback_source]}</small>}
        </div>;

  const outcomeCell = (row) => {
    if (!row.last_outcome) return callsPartial ? 'No scheme call · follow-up calls unavailable' : 'No call recorded';
    return (
      <div className="customer360-cell">
                <span>{OUTCOME_LABELS[row.last_outcome] || customerStatus(row.last_outcome)}</span>
                <small>{SOURCE_LABELS[row.last_outcome_source]} · {customerDate(row.last_outcome_at, true)} IST</small>
            </div>);

  };
  const occasionText = (row) => row.next_occasion_date ?
  `${customerDate(row.next_occasion_date)} · ${OCCASION_TYPE_LABELS[row.next_occasion_type] || 'Occasion'} · ${dayCount(row.days_until)}` :
  'No occasion date recorded';
  const kittyText = (row) => `${KITTY_LABELS[row.kitty_status] || customerStatus(row.kitty_status)}${Number(row.kitty_accounts) > 0 ? ` · ${customerCount(row.kitty_accounts)} account${Number(row.kitty_accounts) === 1 ? '' : 's'}` : ''}${Number(row.manual_kitty_accounts) > 0 ? ` · ${customerCount(row.manual_kitty_accounts)} manually linked` : ''}`;

  /* ── Download (GAP-15) ─────────────────────────────────────────────
     Every page of the APPLIED criteria, at the server's bounded export page
     size, so a Kitty-status or per-salesperson segment does not cost one
     request per fifteen customers. fetchAllPages fails the export when the
     total moves between pages, so a directory that changes mid-download
     never arrives looking complete.
       The rows are the screen's own rows: same guard, same role scope, same
     contact masking — a masked mobile is written masked. The preamble names
     every filter applied and the history window the purchase figures rest
     on, so the file can be read on its own months later. */

  const exportColumns = [
  { key: 'customer_id', label: 'Customer ID', text: true },
  { key: 'customer_name', label: 'Name', format: (value, row) => exportText(value, `Customer ${row.customer_id}`) },
  { key: 'branch_code', label: 'Showroom', text: true, format: (value) => exportText(value, 'Not set') },
  { key: 'branch_name', label: 'Showroom Name', format: (value) => exportText(value) },
  { key: 'mobile', label: 'Mobile', text: true, format: (value) => exportText(value, 'Not set') },
  { key: 'email', label: 'Email', format: (value) => exportText(value, 'Not set') },
  { key: 'rso_name', label: 'Relationship Owner', format: (value, row) => value ? `${value}${row.rso_emp_code ? ` \u00b7 ${row.rso_emp_code}` : ''}` : 'Not set' },
  { key: 'rso_emp_code', label: 'Owner Emp Code', text: true, format: (value) => exportText(value) },
  { key: 'contact_restriction', label: 'Contact', format: (value) => value?.restricted ?
    CONTACT_RESTRICTION_LABELS[value.restriction] || 'Do not contact' : 'No restriction recorded' },
  { key: 'cohort', label: 'Purchase Cohort', format: (value) => value ? COHORT_LABELS[value] || customerStatus(value) : 'Unavailable' },
  /* OB-23: the cohort covers the LINKED identity while the money beside
     it covers this showroom record, so the file says so per row - and
     says how many linked IDs the reader's own access hid. */
  { key: 'cohort_covers', label: 'Cohort Covers', format: (value, row) => value === 'linked_showroom_customer_ids_in_viewer_scope' ?
    `${customerCount(row.cohort_records)} linked showroom ID${row.cohort_records === 1 ? '' : 's'} you can open` :
    'This showroom customer ID only' },
  { key: 'cohort_records_outside_scope', label: 'Linked IDs Outside Your Access', format: (value) => value === null || value === undefined ?
    'Not reported' : String(value) },
  { key: 'inactivity_bucket', label: 'Purchase Inactivity', format: (value, row) => inactivityText(row) },
  { key: 'history_start', label: 'Available History From', format: (value) => exportText(value) },
  { key: 'last_qualifying_purchase', label: 'Last Qualifying Purchase', format: (value) => exportText(value, 'No qualifying purchase observed') },
  { key: 'eligible_bill_count', label: 'Eligible Bills (All History)', format: exportNumber },
  { key: 'eligible_net', label: 'Eligible Net INR', format: exportNumber },
  { key: 'bill_count', label: 'Linked Bills', format: exportNumber },
  { key: 'net_value', label: 'Linked Net INR', format: exportNumber },
  { key: 'last_bill', label: 'Latest Linked Bill', format: (value) => exportText(value, 'No linked bill') },
  { key: 'kitty_status', label: 'Kitty Status', format: (value, row) => kittyText(row) },
  { key: 'kitty_accounts', label: 'Kitty Accounts', format: exportNumber },
  { key: 'callback_state', label: 'Next Callback', format: (value, row) => callbackText(row) },
  { key: 'last_outcome', label: 'Last Call Outcome', format: (value, row) => row.last_outcome ?
    `${OUTCOME_LABELS[row.last_outcome] || customerStatus(row.last_outcome)}${row.last_outcome_at ? ` \u00b7 ${customerDate(row.last_outcome_at, true)} IST` : ''}` :
    'No call recorded' },
  { key: 'next_occasion_date', label: 'Next Occasion', format: (value, row) => occasionText(row) }];

  const exportTotal = Number(result?.total) || 0;
  const exportSegment = async () => {
    if (exportingRef.current || !exportTotal) return;
    exportingRef.current = true;
    setExporting(true);
    const applied = criteria;
    const tid = toast.loading(`Preparing ${customerCount(exportTotal)} customer${exportTotal === 1 ? '' : 's'}\u2026`);
    try {
      let echo = null;
      const all = await fetchAllPages(async ({ page: exportPage, perPage }) => {
        const data = await crmApi.customers({ ...applied, page: exportPage, perPage, export: 1 });
        echo ??= data;
        return data;
      }, {}, { perPage: CRM_EXPORT_PAGE_SIZE });
      /* NOT `window`: shadowing the DOM global for this whole block
         would make any later line here that touches it throw. */
      const historyWindow = echo?.inactivity || result?.inactivity;
      const cohortWindow = echo?.cohort_period || result?.cohort_period;
      const masked = echo?.contact_masked === true;
      const meta = {
        report: 'Customer directory',
        scope: scopeText ? `Customers within your access \u00b7 ${scopeText}` : 'All customers',
        filters: [
        ['Search', applied.q || 'None'],
        ['Showrooms', applied.branchIds.length ? applied.branchIds.map((id) => showroomCode(id) || `Showroom ${id}`) : 'All active showrooms'],
        ['Relationship owner', applied.ownerEmpCode ? ownerLabel(applied.ownerEmpCode) : 'All owners'],
        ['Purchase cohort', cohortLabels[applied.cohort] || applied.cohort],
        ['Purchase inactivity', INACTIVITY_LABELS[applied.inactivity] || applied.inactivity],
        ['Kitty status', KITTY_LABELS[applied.kittyStatus] || applied.kittyStatus],
        ['Callback', CALLBACK_LABELS[applied.callback] || applied.callback],
        ['Last call outcome', OUTCOME_LABELS[applied.outcome] || applied.outcome],
        ['Upcoming occasion', OCCASION_LABELS[applied.occasion] || applied.occasion],
        ['Sort', `${SORT_OPTIONS.find((option) => option.value === applied.sort)?.label || applied.sort} \u00b7 ${DIRECTION_OPTIONS.find((option) => option.value === applied.dir)?.label || 'Default order'}`]],

        dateBasis: 'Purchase figures are as of the export date, India time; callback and occasion dates are India calendar days',
        timezone: REPORT_TIME_ZONE,
        asOf: historyWindow?.as_of || cohortWindow?.to || null,
        coverage: 'Imported sale and payment records within your access; each row states where its own showroom history starts',
        notes: [
        ['History window', historyWindow?.as_of ?
        `All available history through ${historyWindow.as_of}; inactivity thresholds ${historyWindow.thresholds?.months_3 || 'not reported'} (3 months), ${historyWindow.thresholds?.months_6 || 'not reported'} (6 months), ${historyWindow.thresholds?.months_12 || 'not reported'} (12 months)` :
        'Not reported for this export'],
        ['Purchase cohort window', cohortWindow?.from ? `First observed qualifying purchase from ${cohortWindow.from} to ${cohortWindow.to}` : 'Not reported for this export'],
        /* OB-23: two bases in one row, named rather than assumed. */
        ['Figure basis', (echo?.directory_basis || result?.directory_basis)?.note || 'Not reported for this export'],
        ['Never purchased rule', historyWindow?.history_start_config === 'configured' ?
        'Claimed only where the showroom history start is configured and its sales coverage is complete' :
        'Sales history start not configured, so no customer is labelled never purchased'],
        ['Contact', masked ? 'Mobile and email are masked for your role, in the file exactly as on screen' : 'Full contact details, as on screen'],
        ...(purchaseFailed ? [['Not available', 'Purchase history could not be read for this export; purchase columns read "Unavailable"']] : [])]

      };
      downloadCsv(`customer-directory-${historyWindow?.as_of || cohortWindow?.to || 'export'}.csv`, toReportCsv(meta, all.rows, exportColumns));
      toast.success(`${customerCount(all.rows.length)} customer${all.rows.length === 1 ? '' : 's'} downloaded.`, { id: tid });
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not prepare the download.'), { id: tid });
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  const columns = [
  {
    key: 'customer_name', label: 'Customer', render: (row) =>
    <div className="customer360-cell">
                    {profileLink(row)}
                    <small>ID {row.customer_id}</small>
                    {contactChip(row) && <span>{contactChip(row)}</span>}
                    {matchContext(row) && <small>{matchContext(row)}</small>}
                    {sharedMobileText(row.shared_mobile_records) && <small>{sharedMobileText(row.shared_mobile_records)}</small>}
                </div>

  },
  { key: 'branch_code', label: 'Showroom', render: (row) => <span title={row.branch_name}>{row.branch_code || 'Not set'}</span> },
  { key: 'mobile', label: 'Contact', render: (row) => <div className="customer360-cell"><span>{row.mobile || 'Not set'}</span><small>{row.email || 'Email not set'}</small></div> },
  { key: 'rso_name', label: 'Owner', render: (row) => row.rso_name ? `${row.rso_name}${row.rso_emp_code ? ` · ${row.rso_emp_code}` : ''}` : 'Not set' },
  { key: 'eligible_net', label: 'Eligible Purchases', render: eligibleCell },
  {
    key: 'net_value', label: 'Linked Bills', render: (row) =>
    <div className="customer360-cell">
                    <span>{linkedBillsCount(row) || 'No linked bill'}</span>
                    {linkedBillsCount(row) && <small>{money(row.net_value)}</small>}
                    <small>{row.last_bill ? `Latest ${customerDate(row.last_bill)}` : 'No linked bill'}</small>
                    {manualBillsText(row) && <small>{manualBillsText(row)}</small>}
                </div>

  },
  { key: 'kitty_status', label: 'Kitty', render: kittyText },
  { key: 'inactivity_bucket', label: 'Inactivity', render: inactivityText },
  { key: 'next_callback_at', label: 'Next Callback · IST', render: callbackCell },
  { key: 'last_outcome', label: 'Last Outcome', render: outcomeCell },
  { key: 'next_occasion_date', label: 'Next Occasion', render: occasionText }];


  /* OB-23: how many rows on this page have a linked showroom ID this viewer
     cannot open. A COUNT only - the server never sends their ids, codes or
     names - said out loud so the cohort is never read as the whole person
     when it is not. */
  const cohortHiddenRows = (result?.rows || []).filter((row) => Number(row.cohort_records_outside_scope) > 0).length;

  const unlinkedReviewable = linkReviewAvailable && Array.isArray(unlinked?.bills) && unlinked.bills.some((bill) => bill.reason !== 'sales_only');

  return (
    <Surface className="customer360-page">
            <PageHeader
              title="Customer Directory"
              subtitle="Find a customer, then filter by purchase recency, Kitty, callbacks, outcomes and occasions."
            />

            {linkReviewAvailable &&
      <TabStrip label="Customer directory views" value={activeView} onChange={chooseView} tabs={[
      { value: 'customers', label: 'Customers', id: 'customer-directory-tab-customers', panelId: 'customer-directory-panel-customers' },
      // The review panel mounts on first open; until then the tab controls nothing in the DOM.
      { value: 'links', label: 'Link review', id: 'customer-directory-tab-links', panelId: reviewOpened ? 'customer-directory-panel-links' : undefined }]
      } />
      }
            <div id="customer-directory-panel-customers" role={linkReviewAvailable ? 'tabpanel' : undefined}
      aria-labelledby={linkReviewAvailable ? 'customer-directory-tab-customers' : undefined}
      hidden={activeView !== 'customers'} style={activeView === 'customers' ? PANEL : undefined}>
                {/* Mounted only while this tab is open (see LinkReview). */}
                {activeView === 'customers' && <Tools
          search={search}
          onSearch={(value) => {
            setSearch(value);
            if (!composing) update({ q: value.trim() });
          }}
          searchPlaceholder={contactMasked ? 'Name, ID, full mobile, exact email, bill or Kitty account' : 'Name, ID, phone, email, exact bill or Kitty account'}
          searchLabel="Find customer"
          /* `all` names each select's unfiltered value, so the phone "Filters N"
             button counts only filters actually applied. */
          filters={[
          {
            type: 'multi',
            key: 'showrooms',
            label: 'Showrooms',
            values: criteria.branchIds,
            options: showrooms.map((row) => ({ value: String(row.branch_id), label: `${row.code} · ${row.name}` })),
            placeholder: 'All active showrooms',
            onChange: (value) => update({ branchIds: (value || []).map(String) })
          },
          {
            type: 'select',
            key: 'owner',
            label: 'Relationship owner',
            value: criteria.ownerEmpCode,
            options: [
            { value: '', label: 'All owners' },
            { value: 'unassigned', label: 'No relationship owner' },
            ...(owners || []).map((row) => ({ value: String(row.rso_emp_code), label: `${row.rso_name || 'RSO'} · ${row.rso_emp_code}` }))],

            disabled: owners === null,
            help: owners === null ? 'Owners could not load.' : undefined,
            onChange: (value) => update({ ownerEmpCode: value || '' })
          },
          {
            type: 'select',
            key: 'cohort',
            label: 'Purchase cohort',
            value: criteria.cohort,
            all: 'all',
            options: options(cohortLabels),
            onChange: (value) => update({ cohort: value || 'all' })
          },
          {
            type: 'select',
            key: 'inactivity',
            label: 'Purchase inactivity',
            value: criteria.inactivity,
            all: 'all',
            options: options(INACTIVITY_LABELS),
            onChange: (value) => update({ inactivity: value || 'all' })
          },
          {
            type: 'select',
            key: 'kitty',
            label: 'Kitty status',
            value: criteria.kittyStatus,
            all: 'all',
            options: options(KITTY_LABELS),
            onChange: (value) => update({ kittyStatus: value || 'all' })
          },
          {
            type: 'select',
            key: 'callback',
            label: 'Callback',
            value: criteria.callback,
            all: 'all',
            options: options(CALLBACK_LABELS),
            onChange: (value) => update({ callback: value || 'all' })
          },
          {
            type: 'select',
            key: 'outcome',
            label: 'Last call outcome',
            value: criteria.outcome,
            all: 'all',
            options: options(OUTCOME_LABELS),
            onChange: (value) => update({ outcome: value || 'all' })
          },
          {
            type: 'select',
            key: 'occasion',
            label: 'Upcoming occasion',
            value: criteria.occasion,
            all: 'all',
            options: options(OCCASION_LABELS),
            onChange: (value) => update({ occasion: value || 'all' })
          },
          {
            type: 'select',
            key: 'dir',
            label: 'Order',
            value: criteria.dir,
            options: DIRECTION_OPTIONS,
            onChange: (value) => update({ dir: value || '' })
          }]
          }
          sort={criteria.sort}
          onSort={(value) => update({ sort: value || 'name' })}
          sortOptions={SORT_OPTIONS}
          actions={
          <>
            <Button label="Download CSV" variant="secondary" onClick={exportSegment} disabled={!exportTotal || listQ.isFetching} />
            <Button label="Refresh" variant="secondary" onClick={() => listQ.refetch()} />
          </>
          } />}
        
                {optionsQ.error && <p role="alert" className="customer360-note">Filter options could not load. <Button label="Retry filters" variant="ghost" onClick={() => optionsQ.refetch()} /></p>}
                {listQ.backgroundError && <p role="status" className="customer360-note">Refresh failed. Previously loaded results remain visible.</p>}
                {exactRow &&
        <div className="customer360-toolbar" role="status">
                        <p className="customer360-note">One exact match: {exactRow.customer_name || `Customer ${exactRow.customer_id}`}{matchContext(exactRow) ? ` · ${matchContext(exactRow)}` : ''}</p>
                        <Button label="Open profile" onClick={() => navigate(profilePath(exactRow), { state: profileState })} />
                    </div>
        }
                {unlinked?.count > 0 &&
        <p role="status" className="customer360-note">
                        Bill {criteria.q} found but not linked to a customer: {unlinked.bills.map((bill) => `${fyLabel(bill.fy_year)} · ${bill.branch_code || 'showroom not recorded'} (${UNLINKED_REASONS[bill.reason] || customerStatus(bill.reason)})`).join('; ')}
                        {unlinked.count > unlinked.bills.length ? ` · and ${customerCount(unlinked.count - unlinked.bills.length)} more` : ''}.
                        {unlinkedReviewable && <>{' '}<Button label="Review in Link review" variant="ghost" onClick={() => openLinkReview(criteria.q)} /></>}
                    </p>
        }
                {linkOverridesMissing &&
        <p role="status" className="customer360-note">
                        Manual link corrections are not configured on this database yet. Linked bills and Kitty show source links only.
                    </p>
        }
                {unlinked?.status === 'failed' && <p role="status" className="customer360-note">Unlinked bill lookup could not load; linked matches are shown.</p>}
                {purchaseFailed &&
        <p role="alert" className="customer360-note">
                        Eligible purchase figures could not load. Linked bills and the other columns are shown; eligible figures and inactivity show as unavailable.
                        {' '}<Button label="Retry" variant="ghost" onClick={() => listQ.refetch()} />
                    </p>
        }
                {callbacksPartial && <p role="status" className="customer360-note">Follow-up task storage is not configured. Callbacks show scheme calling only.</p>}
                {callsPartial && <p role="status" className="customer360-note">Follow-up call storage is not configured. Last outcomes show scheme calling only.</p>}
                {scopeText &&
        <p role="status" className="customer360-note">
                        <strong>Within your access</strong> · {scopeText}. Counts, linked bills and eligible purchases cover these customers only, not the whole business.
                    </p>
        }
                {contactMasked &&
        <p role="note" className="customer360-note">
                        Phone and email are masked for your role; the full number shows on follow-ups assigned to you. Search by the full 10-digit mobile or the exact email.
                    </p>
        }
                {result?.directory_basis?.note &&
        <p role="note" className="customer360-note" data-directory-basis={result.directory_basis.cohort}>
                        {result.directory_basis.note}
                        {result.sections?.cohort_identity === 'failed' ?
          ' The linked identity could not be read for this page, so the cohort covers this showroom customer ID only.' : ''}
                        {cohortHiddenRows > 0 ?
          ` ${customerCount(cohortHiddenRows)} customer${cohortHiddenRows === 1 ? ' on this page has' : 's on this page have'}` +
          ' linked showroom IDs outside your access; those IDs are NOT included in the cohort.' : ''}
                    </p>
        }
                {result &&
        <p className="customer360-note">
                        Bills as of {result.bills_as_of ? `${customerDate(result.bills_as_of, true)} IST` : 'not recorded'}
                        {result.stale ? ` · may be out of date: ${STALE_REASONS[result.stale_reason] || 'freshness unknown'}` : ''}.
                        {' '}Eligible purchases use the observed qualifying definition as of {customerDate(result.purchase_history_as_of)}.
                        {' '}{scopeText ? 'Linked bills cover the available linked records of the customers within your access.' : 'Linked bills cover all available linked records.'}
                        {result.link_overrides === 'ok' ? ' Linked bills and Kitty include audited manual link corrections, counted as manual links; eligible purchases, cohort and inactivity still count source links only.' : ''}
                        {' '}Customers sharing a mobile are listed separately and never merged.
                    </p>
        }

                                {listQ.loading && !listQ.error && !result ? <SkeletonRows count={8} /> : null}
                {listQ.error && !result ?
        <Banner tone="danger" title="Customer records could not load" body="Try again."
        action={<Button label="Retry" variant="ghost" onClick={() => listQ.refetch()} />} /> :
        null}
                {!listQ.loading && result && !(result?.rows || []).length ?
        <EmptyState
          title={chips.length ? 'No matching customers' : 'No customer records yet'}
          body={chips.length ?
          criteria.q ? 'Try another search or clear the filters. Bills and Kitty accounts match on the exact number.' : 'Try other filters or clear them.' :
          'Imported customer records will appear here after a successful sync.'}
          action={chips.length ? <Button label="Clear filters" variant="outline" onClick={reset} /> : undefined} /> :

        null}
                {(result?.rows || []).length > 0 ?
        <>
                        <RecordList
            items={directoryRecordItems(
              result.rows,
              columns,
              (row) => row.unique_customer_id
            )} />
          
                        <Pager
            page={shownPage}
            pages={result?.pages || 0}
            records={result?.total || 0}
            onGo={(next) => setCriteria((old) => ({ ...old, page: next }))} />
          
                    </> :
        null}

                {coverageAvailable &&
        <Section title="Data coverage" sub="Linked, ambiguous and unmatched records per showroom" defaultOpen={false}>
                        <DataCoverage branchIds={criteria.branchIds} />
                    </Section>
        }
            </div>
            {linkReviewAvailable && reviewOpened &&
      <div id="customer-directory-panel-links" role="tabpanel" aria-labelledby="customer-directory-tab-links"
      hidden={activeView !== 'links'} style={activeView === 'links' ? PANEL : undefined}>
                    <LinkReview key={review.key} showrooms={showrooms} profileState={profileState} initialQuery={review.query} active={activeView === 'links'} />
                </div>
      }
        </Surface>);

}