import { Section, PageHeader, Surface } from "../../anvatrix/Chrome.jsx";import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { TextField, SelectField } from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { Badge, Button } from '../../anvatrix/Button.jsx';
import { Banner, Pager, SkeletonRows } from '../../anvatrix/Data.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { downloadCsv } from '../../utils/csv.js';
import { KITTY_BILL_CLASSES, KITTY_BILL_MIXES, SLAB_BASIS_HEADS, kittyBillBase, kittyBillShape, kittyBillUpsellDraft, seedRsoIncentive, incentiveFingerprint, reviewRsoIncentive, rsoIncentivePayload, specialTagReportCsv } from './rsoIncentiveModel.js';
import { LEAVE_WHILE_SAVING, isBlankValue, reasonRefusal, slabLaddersForSave, slabsByThreshold, reviewDialogMessage, reviewDialogTitle, useLeaveGuard, useReasonPrompt } from './targetEditorModel.js';
import { EditedBadge, MonthStatus, ReadValue, SummaryStrip, TargetCard, plainNumber, rupees } from './TargetCards.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';

const ADMIN_ROLES = ['super_admin', 'admin'];
const currentMonth = () =>
new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

/* Heads that carry slab ladders. unit drives the default rate type (% vs ₹). */
const SLAB_HEADS = [
{ slug: 'kitty', label: 'Kitty (net value)', unit: '%' },
{ slug: 'diamond', label: 'Diamond (% of sale)', unit: '%' },
{ slug: 'antique', label: 'Antique / PJWS (% of sale)', unit: '%' },
{ slug: 'collection', label: 'Kitty Collection (flat ₹)', unit: '₹' }];

/* What a % rate is a share of, for the read-mode rate text. */
const RATE_OF = { kitty: 'of kitty net value', diamond: 'of diamond value', antique: 'of antique value', collection: 'of collection' };
const BONUS_HEADS = ['gold-plain', 'diamond', 'antique', 'others', 'kitty', 'collection'];
const GATE_HEADS = ['gold-plain', 'diamond', 'antique', 'others', 'kitty', 'collection'];
const GATE_METRICS = [
{ v: 'store_total_sale', label: 'Store total sale' },
{ v: 'store_category_sale', label: 'Store category sale' },
{ v: 'kitty_vs_store_kitty', label: 'Kitty vs store kitty target' },
{ v: 'collection', label: 'Collection target' }];

/* Friendly head labels — Antique IS PJWS (one and the same). */
const HEAD_LABEL = { 'gold-plain': 'Gold Plain', diamond: 'Diamond', antique: 'Antique / PJWS', others: 'Others', kitty: 'Kitty', collection: 'Kitty Collection' };
/* Canonical main categories. There is NO separate "antique" category — it is
   pjws. */
const MAIN_CATS = [
{ v: '', label: '(all categories)' },
{ v: 'gold-plain', label: 'Gold Plain' },
{ v: 'diamond-jewellery', label: 'Diamond' },
{ v: 'pjws', label: 'Antique / PJWS' },
{ v: 'others', label: 'Others' }];


const blankSlab = (head) => ({ threshold_pct: '', rate: '', rate_type: head === 'collection' ? 'flat' : 'pct' });
const blankBonus = () => ({ head_slug: 'diamond', main_category: '', tag_threshold: 40000, bonus_pct: '', min_tier: 2 });
const blankGate = () => ({ head_slug: 'diamond', gate_metric: 'store_total_sale', gate_category: '', threshold_pct: 80, slabs_down: 1, direction: 'down' });
/* Gate direction — Down: metric threshold se NEECHE ho to slab girti hai;
   Up: metric threshold par/upar ho to slab chadhti hai (owner 2026-07-05). */
const GATE_DIRECTIONS = [
{ v: 'down', label: 'Down — if below %' },
{ v: 'up', label: 'Up — if ≥ %' }];

/* Negative kitty WINDOW ka cut kis rate par kate (owner 2026-07-31; periods ≥ 2
   par hi lagta hai). Fixed = purana flat %; Previous = jis pichle window me
   actually paisa bana tha uska slab rate.
   Carry (owner 16-Oct-2026, "only RSO"): aakhri se pehle ke cycle par koi
   cut nahi; negative cycle ₹0 deta hai aur uska negative agle cycle me "Old
   Cycle Premature" ban kar ghatta hai. Aakhri cycle ka negative Final Value
   (carried negative samet) Deduct % par katta hai (owner 16-Oct-2026: "last
   wale me to cut krna he hame", "% cut hona chaiye"; −9,000 → −₹900). Subah
   wala "mahine ke saath khatam" isi ne badla. */
const NEG_BASIS = [
{ v: 'fixed_pct', label: 'Fixed % (below)' },
{ v: 'prev_period_slab', label: "Previous period's slab %" },
{ v: 'carry_next_period', label: 'Carry to next cycle, cut on last' }];
/* The same choice as a summary-tile caption. Seven tiles share the row since
   "Kitty on bill" joined them (9-Oct-2026), and the full label ended in "…".
   Under carry the tile shows the saved Deduct %, as the other bases do, over
   "Last cycle only": that % is cut on the last cycle alone (owner
   16-Oct-2026, "yaha jitna likha ho utna samje"). */
const NEG_BASIS_SHORT = { fixed_pct: 'Fixed %', prev_period_slab: 'Previous slab %', carry_next_period: 'Last cycle only' };
/* The "Deduct % of negative" hint follows the basis. Under carry the % cuts
   the last cycle's negative Final Value only. One line each, so the hint
   never pushes a neighbour (owner 24-Sep-2026). */
const NEG_CUT_HELP = {
  fixed_pct: '% of a negative kitty value',
  prev_period_slab: 'Fallback only, when no earlier window paid',
  carry_next_period: "Cut on the last cycle's negative Final Value"
};

/* Diamond and Antique only (owner 9-Oct-2026): what a slab threshold is a % of.
   Own target = the RSO's own sale ÷ own target, as always. Showroom share =
   the showroom's sale of that category ÷ its total sale; the slab % is still
   paid on the RSO's own sale. Saved per month and per head. */
const SLAB_BASIS = [
{ v: 'own_target', label: "RSO's own target %" },
{ v: 'showroom_share', label: 'Showroom share %' }];
/* Plain names for the hint: "Antique / PJWS sale ÷ …" would read as a division. */
const BASIS_HEAD = { diamond: 'Diamond', antique: 'Antique' };
const basisHint = (slug, basis) => basis === 'showroom_share' ?
`Showroom's ${BASIS_HEAD[slug]} sale ÷ showroom's total sale. Paid on the RSO's own ${BASIS_HEAD[slug]} sale.` :
`RSO's own ${BASIS_HEAD[slug]} sale ÷ the RSO's own ${BASIS_HEAD[slug]} target.`;

/* Kitty on bill (owner 9-Oct-2026): a flat ₹ for each qualifying sale bill, at
   one of three rates picked by the main categories on the bill.
   Owner 10-Oct-2026 midday (spec section 13): which bill qualifies is
   redefined. New method: the bill's invoice amount is a set multiple of the
   SLS amount paid on it, or more, both from the Payment-Wise Collection data.
   Old method, the one every rule saved before that is on until a Super admin
   saves it again: the Kitty discount (SLS + Draw discount) is a set share of
   the bill, or more (BILL_BASE says of which bill value). The form offers
   only the new method; a rule that is still on the old one is shown, as
   text, exactly as it always was.
   Owner 10-Oct-2026 afternoon (spec section 14): the new method is entered,
   stored and shown in the owner's own formula, the upsell %, (Invoice_Amt −
   SLS) ÷ Invoice_Amt at "Min upsell %" or more. At the owner's 50 that picks
   the very bills a multiple of 2 picks; the owner did not recognise the rule
   in "Min bill ÷ SLS = 2". The form offers only the upsell %. A rule the
   release of midday saved as a multiple is shown, as text, exactly as that
   release showed it, until a Super admin saves it again. */
const BILL_RATE_LABEL = { gold_plain: 'Gold Plain', antique: 'Antique', diamond: 'Diamond' };
const BILL_MIX_LABEL = {
  gold_plain: 'Gold Plain only',
  diamond: 'Diamond only',
  antique: 'Antique only',
  'gold_plain+diamond': 'Gold Plain + Diamond',
  'diamond+antique': 'Diamond + Antique',
  'gold_plain+antique': 'Gold Plain + Antique',
  'gold_plain+diamond+antique': 'Gold Plain + Diamond + Antique' };
const BILL_RULE = [
{ v: 'on', label: 'On' },
{ v: 'off', label: 'Off' }];
const BILL_OTHERS = [
{ v: 'ignore', label: 'Not counted' },
{ v: 'gold_plain', label: 'Count as Gold Plain' }];
/* The rule's one figure (owner 10-Oct-2026 afternoon, spec 14.6): the least
   upsell % a bill must show. One label names it as a field, as text, in the
   note a Super admin reads while storing a month as one, and in the help.
   The formula is the owner's own, with the report's column names. It is the
   help line under the field, and that note and the help block write it the
   same way. */
const BILL_UPSELL_LABEL = 'Min upsell %';
const BILL_UPSELL_FORMULA = '(Invoice_Amt − SLS) ÷ Invoice_Amt';
/* Text only since that afternoon, for a rule the release of midday saved as
   a multiple: how many times the SLS amount paid on a bill its invoice
   amount must be, at least. */
const BILL_MULTIPLE_LABEL = 'Min bill ÷ SLS';
/* Old method only, and only as text since 10-Oct-2026 midday: "Bill value
   from" (owner 10-Oct-2026 morning, saved with the rule) is which value of
   the bill its Min Kitty share % is a share of, the MRP with tax or the final
   sale price with tax. `of` ends the rule sentence and `tile` ends the
   summary tile's caption. */
const BILL_BASE = {
  mrp_with_tax: { label: 'MRP with tax', of: "the bill's MRP (with tax)", tile: 'MRP' },
  final_price_with_tax: { label: 'Final price with tax', of: "the bill's final sale price (with tax)", tile: 'final price' } };
/* The note above the cards while the month's stored rule is not yet an upsell
   % (spec 13.4, 14.6). Whoever reads the section is told which of the two
   older shapes it is in: still on the old method, or saved as a multiple
   (with the multiple it holds; a rule that holds none reads a word, never a
   figure made up here). A Super admin is told what saving does once Edit has
   turned the draft into a rule by upsell %. */
const BILL_OLD_METHOD_NOTE = "This month's rule is still on the old method (Kitty discount as a share of the bill). A Super admin moves it to the new method by opening Edit and saving.";
const billMultipleNote = (multiple) => `This month's rule is saved as a multiple of the SLS amount (${multiple == null ? 'multiple not set' : `bill ≥ ${multiple} × SLS`}). A Super admin stores it as an upsell % by opening Edit and saving.`;
const BILL_STORES_NOTE = `Saving stores this month's rule as an upsell %: ${BILL_UPSELL_FORMULA} must be at least "${BILL_UPSELL_LABEL}".`;
/* The first line of "How Kitty on bill works" while one of the first two
   notes is shown (the stored rule in an older shape, the section as text).
   The block explains the upsell %, the only rule the form offers; read as
   plain fact there it would describe a rule that month is not paid on. */
const BILL_HELP_OLD_METHOD = "This explains the new method. This month's rule is still on the old one (see the note above).";
const BILL_HELP_MULTIPLE = "This explains the rule as an upsell %. This month's rule is still saved as a multiple of the SLS amount (see the note above).";
/* A blank ₹, % or multiple of this section reads as a word, never ₹0. */
const NOT_SET = 'Not set';


export default function SetRsoIncentive() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const candidate = params.get('month');
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(candidate || '') && candidate <= currentMonth() ? candidate : currentMonth();
  const actorKey = `${user?.account_type}:${user?.id}:${user?.role}`;
  return <RsoIncentiveEditor key={`${actorKey}:${month}`} month={month} actorKey={actorKey}
  onMonthChange={(value) => setParams({ month: value || currentMonth() })} />;
}

function RsoIncentiveEditor({ month, actorKey, onMonthChange }) {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user?.role);
  /* Owner 9-Oct-2026 (spec section 6): only a Super admin may create, change,
     switch on or off, or clear the Kitty on bill rule. For an admin that
     section stays as text while the rest of the page is edited, and the model
     keeps the rule exactly as the API sent it, sends it back untouched and
     does not check its figures. The API refuses any other save (403): this is
     the screen agreeing with that, not the guard. */
  const canEditBill = user?.role === 'super_admin';
  const billAccess = { billEditable: canEditBill };
  const navigate = useNavigate();
  const queryKey = useMemo(() => ['targets', 'incentive', { month }], [month]);
  const draftKey = useMemo(() => ['targets', 'incentive-draft', actorKey, month], [actorKey, month]);
  const restored = useRef(queryClient.getQueryData(draftKey));
  /* The unsaved draft must survive navigation for the whole session. This
     observer gives its query an Infinity gcTime (queryClient.js also defaults
     the prefix), and never re-renders the editor on its own writes. */
  useQuery({ queryKey: draftKey, queryFn: () => null, enabled: false, initialData: null,
    staleTime: Infinity, gcTime: Infinity, notifyOnChangeProps: [] });
  const [cfg, setCfg] = useState(restored.current?.cfg || null);
  const [baseline, setBaseline] = useState(restored.current?.baseline || null);
  const [editing, setEditing] = useState(Boolean(restored.current?.cfg) && isAdmin);
  const [operation, setOperation] = useState('');
  const [failure, setFailure] = useState('');
  const [errors, setErrors] = useState({});
  const [confirm, setConfirm] = useState(null);
  const reasonPrompt = useReasonPrompt();
  const [hold, setHold] = useState('');
  const [specialPage, setSpecialPage] = useState(1);
  /* Bumped to move focus to a field that has no error (a reviewed warning). */
  const [focusRequest, setFocusRequest] = useState(0);
  const pending = useRef(false);
  const fileRef = useRef(null);
  const formRef = useRef(null);
  const failureRef = useRef(null);
  const focusField = useRef(null);
  const editingRef = useRef(null);
  const cfgQ = useApiQuery(queryKey, () => targetsApi.incentive(month));
  const loading = cfgQ.loading;
  const scheme = cfgQ.data?.scheme || null;
  const source = cfgQ.data?.source || 'default';
  const isLocked = scheme?.status === 'locked';
  const dirty = Boolean(editing && cfg && incentiveFingerprint(cfg) !== incentiveFingerprint(baseline));
  const serverChanged = Boolean(editing && baseline && cfgQ.data &&
  incentiveFingerprint(seedRsoIncentive(cfgQ.data, billAccess)) !== incentiveFingerprint(baseline));
  const busy = Boolean(operation);
  const ro = !editing || busy;
  useEffect(() => {if (failure && !busy) failureRef.current?.focus();}, [failure, busy]);

  useEffect(() => {
    if (cfgQ.data && !editing) {
      const value = seedRsoIncentive(cfgQ.data, billAccess);setCfg(value);setBaseline(value);
    }
    /* billAccess is rebuilt each render; canEditBill is the value it carries. */
  }, [cfgQ.data, editing, canEditBill]);
  useEffect(() => {
    /* Keep the observed query and clear its data rather than removing it. */
    if (dirty) queryClient.setQueryData(draftKey, { cfg, baseline });else
    if (queryClient.getQueryData(draftKey) != null) queryClient.setQueryData(draftKey, null);
  }, [cfg, baseline, dirty, draftKey]);
  useEffect(() => {
    const id = focusField.current;
    if (!id) return undefined;
    const section = id.startsWith('inc-special-') ? 'tgx-inc-special' : id.startsWith('inc-slab-') ? 'tgx-inc-slabs' :
    id.startsWith('inc-bonus-') ? 'tgx-inc-bonus' : id.startsWith('inc-gate-') ? 'tgx-inc-gates' :
    id.startsWith('inc-bill-') ? 'tgx-inc-bill' : 'tgx-inc-negcut';
    const toggle = formRef.current?.querySelector(`[aria-controls="${section}"]`);
    if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
    const frame = requestAnimationFrame(() => {document.getElementById(id)?.focus();focusField.current = null;});
    return () => cancelAnimationFrame(frame);
  }, [errors, specialPage, focusRequest]);

  /* Owner 10-Oct-2026 midday (spec 13.4) and afternoon (spec 14.6): the
     screen offers only the Kitty on bill rule by upsell %, so pressing Edit
     turns a Super admin's draft into one (kittyBillUpsellDraft). A month
     whose stored rule is on the old method, or saved as a multiple, keeps
     its switch, amounts, rate table and Others choice. Its "Min upsell %" is
     50, except for a rule saved at another multiple than 2: that one is
     blank, for the Super admin to type (nothing is worked out from a
     multiple). It is an unsaved change from that moment, which it is,
     because saving changes the rule. Only the draft moves. The baseline
     stays the stored rule, so Cancel puts it back (discard, below) and a
     change made elsewhere while editing is still seen. A rule already by
     upsell %, and the pre-fill, come out as they went in. Anyone else's
     draft keeps the rule exactly as the API sent it. */
  const startEditing = () => {
    if (canEditBill) setCfg((current) => current && { ...current, kittyBill: kittyBillUpsellDraft(current.kittyBill) });
    setEditing(true);
  };
  /* Read mode shows what is stored, never the draft (spec 13.4). What is
     stored is the API's reply, and the page can hold none: a draft is kept
     for the whole session, the config query only for five minutes after the
     page was left, so the page can reopen on a kept draft while the config is
     fetched again, or after that fetch failed. Then the baseline goes back,
     the config this draft was started from. Since 10-Oct-2026 midday a Super
     admin's draft differs from it as soon as Edit is pressed on a month
     stored in an older shape, and a discard that kept the draft read that
     month, as text, as the rule it was never saved as. */
  const discard = () => {
    setEditing(false);setErrors({});setFailure('');
    queryClient.setQueryData(draftKey, null);
    if (cfgQ.data) {const value = seedRsoIncentive(cfgQ.data, billAccess);setCfg(value);setBaseline(value);} else setCfg(baseline);
  };
  /* Nothing unsaved: navigation always goes ahead, and other actions wait for
     the running operation. Unsaved changes: ask first, or, while they are
     still saving, hold the link and say why. */
  const requestLeave = (action, copy = {}) => {
    if (!dirty) {if (copy.navigation || !pending.current) action?.();return;}
    if (pending.current) {if (copy.navigation) setHold(LEAVE_WHILE_SAVING);return;}
    setConfirm({ title: 'Discard unsaved incentive changes?', message: `Your changes for ${prettyMonth(month)} have not been saved.`, label: 'Discard changes', action: () => {discard();action?.();} });
  };
  const leaveTo = (to) => requestLeave(() => navigate(to), { navigation: true });
  useLeaveGuard({ active: dirty, onNavigate: leaveTo });
  const begin = (name) => {
    if (pending.current || !isAdmin) return false;
    pending.current = true;setOperation(name);setFailure('');return true;
  };
  const finish = () => {pending.current = false;setOperation('');setHold('');};
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey });
    queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] });
  };
  const upd = (fn) => setCfg((current) => {const next = structuredClone(current);fn(next);return next;});
  const setSetting = (patch) => upd((next) => {next.settings = { ...next.settings, ...patch };});
  const setSlab = (head, index, patch) => upd((next) => {next.slabs[head][index] = { ...next.slabs[head][index], ...patch };});
  const addSlab = (head) => upd((next) => {next.slabs[head].push(blankSlab(head));});
  const rmSlab = (head, index) => upd((next) => {next.slabs[head].splice(index, 1);});
  const setBasis = (head, value) => upd((next) => {next.slabBasis = { ...next.slabBasis, [head]: value };});
  const setBill = (patch) => upd((next) => {next.kittyBill = { ...next.kittyBill, ...patch };});
  const setBillMix = (mix, value) => upd((next) => {next.kittyBill.mix = { ...next.kittyBill.mix, [mix]: value };});
  const setBonus = (index, patch) => upd((next) => {next.tagBonuses[index] = { ...next.tagBonuses[index], ...patch };});
  const addBonus = () => upd((next) => {next.tagBonuses.push(blankBonus());});
  const rmBonus = (index) => upd((next) => {next.tagBonuses.splice(index, 1);});
  const setGate = (index, patch) => upd((next) => {next.gates[index] = { ...next.gates[index], ...patch };});
  const addGate = () => upd((next) => {next.gates.push(blankGate());});
  const rmGate = (index) => upd((next) => {next.gates.splice(index, 1);});
  const setSpecial = (index, patch) => upd((next) => {next.specialTags[index] = { ...next.specialTags[index], ...patch };});
  const addSpecial = () => {upd((next) => {next.specialTags.push({ main_category: '', tag_id: '', rate: '', rate_type: 'pct' });});setSpecialPage(Math.ceil(((cfg?.specialTags.length || 0) + 1) / PAGINATION_PAGE_SIZE));};
  const rmSpecial = (index) => {upd((next) => {next.specialTags.splice(index, 1);});setSpecialPage((page) => Math.min(page, Math.max(1, Math.ceil((cfg.specialTags.length - 1) / PAGINATION_PAGE_SIZE))));};
  const clearError = (id, action) => (value) => {setErrors((current) => ({ ...current, [id]: undefined }));action(value);};
  const numberField = (id, label, value, action, extra = {}) => {
    const { labelHidden = false, ...rest } = extra;
    return (
      <TextField
        id={id}
        {...labelHidden ? { 'aria-label': label, label: undefined } : { label }}
        type="number"
        step="any"
        value={value ?? ''}
        onChange={clearError(id, action)}
        error={errors[id]}
        disabled={ro}
        placeholder={MISSING.target}
        {...rest} />);


  };
  /* labelHidden: inside a slab or tag table the column header is the visible
     label, and the control carries the full name for assistive tech. extra
     adds a hint (help), or a fuller name where two cards share one label. */
  const selectField = (label, value, options, action, disabled = ro, labelHidden = false, extra = {}) =>
  <SelectField
    label={labelHidden ? undefined : label}
    ariaLabel={label}
    value={value}
    options={options}
    onChange={action}
    disabled={disabled}
    {...extra} />;


  const categories = (value) => {
    const options = MAIN_CATS.map((item) => ({ value: item.v, label: item.label }));
    return value && !options.some((item) => item.value === value) ? [...options, { value, label: value }] : options;
  };
  const heads = BONUS_HEADS.map((value) => ({ value, label: HEAD_LABEL[value] }));
  const units = [{ value: 'pct', label: '%' }, { value: 'flat', label: '₹' }];
  const specialPageRows = (cfg?.specialTags || []).slice((specialPage - 1) * PAGINATION_PAGE_SIZE, specialPage * PAGINATION_PAGE_SIZE).
  map((row, offset) => ({ ...row, index: (specialPage - 1) * PAGINATION_PAGE_SIZE + offset }));
  const dlTemplate = async () => {
    try {downloadBlob(await targetsApi.incentiveSpecialTemplate(), 'special-tags-template.csv');}
    catch (error) {toast.error(getApiErrorMessage(error));}
  };
  /* "Download current" carries its report block (SEC-19); Upload CSV reads
     the table under it, so the file still round-trips. */
  const dlCurrent = () => {
    const tags = cfg.specialTags || [];
    downloadCsv(`special-tags-${month}.csv`, specialTagReportCsv(tags, {
      report: 'Special tag incentives',
      scope: 'RSO incentive configuration (all showrooms)',
      filters: [['Month', prettyMonth(month)]],
      dateBasis: 'Configuration month',
      asOf: editing && dirty ? 'Unsaved draft shown on screen' : `Saved configuration${isLocked ? ' (month locked)' : ''}`,
      coverage: `${tags.length} special tag${tags.length === 1 ? '' : 's'} in this configuration`,
      notes: [['Re-import', 'Upload CSV on Set RSO Incentive reads the table below this block']]
    }));
  };
  const onUploadSpecial = async (event) => {
    const file = event.target.files?.[0];event.target.value = '';
    if (!file || !editing || !begin('import')) return;
    try {
      const response = await targetsApi.incentiveSpecialImport(file);
      const rows = (response.rows || []).map((row) => ({ ...row, main_category: row.main_category || '' }));
      if (!rows.length) {setFailure('No valid special tags were found. Your current draft has been kept.');return;}
      setConfirm({ title: 'Replace special tag draft?', message: `${rows.length} parsed tags will replace ${cfg.specialTags.length} current tags. Review the rows before saving the month.`, label: 'Use imported tags', action: () => {upd((next) => {next.specialTags = rows;});setSpecialPage(1);setErrors({});} });
    } catch (error) {setFailure(getApiErrorMessage(error, 'Could not import special tags. Your draft has been kept.'));} finally
    {finish();}
  };
  /* Bring a field into view — its special-tag page and collapsed section
     are opened by the focus effect — then focus it. */
  const focusOn = (id) => {
    if (!id) return;
    focusField.current = id;
    const match = id.match(/^inc-special-(\d+)-/);if (match) setSpecialPage(Math.floor(Number(match[1]) / PAGINATION_PAGE_SIZE) + 1);
    setFocusRequest((value) => value + 1);
  };
  const persist = async (config = cfg) => {
    if (!editing || serverChanged || !begin('save')) return;
    try {
      await queryClient.cancelQueries({ queryKey, exact: true });
      const result = await targetsApi.saveIncentive(month, rsoIncentivePayload(config, billAccess));
      queryClient.setQueryData(queryKey, result);const value = seedRsoIncentive(result, billAccess);
      setCfg(value);setBaseline(value);setEditing(false);queryClient.setQueryData(draftKey, null);
      toast.success('Incentive config saved');invalidate();
    } catch (error) {setFailure(getApiErrorMessage(error, 'Could not save incentive. Your draft has been kept.'));} finally
    {finish();}
  };
  /* Errors (a blank or unreadable value the API would skip or refuse) block
     and take focus. Negative values save after one review (owner decision
     OQ-16, warn-only): Save anyway sends the draft as typed, Go back keeps it
     and focuses the first value named. */
  const onSave = (event) => {
    event.preventDefault();
    if (!editing || pending.current || serverChanged) return;
    /* Owner decision (24-Sep-2026): the save stores every ladder in threshold
       order, so the draft is put in that order first — the review, the payload
       and a server error's row then name the rung the screen shows. */
    const next = { ...cfg, slabs: slabLaddersForSave(cfg.slabs) };
    if (incentiveFingerprint(next) !== incentiveFingerprint(cfg)) setCfg(next);
    const review = reviewRsoIncentive(next, billAccess);setErrors(review.errors);setFailure('');
    const first = Object.keys(review.errors)[0];
    if (first) {focusOn(first);return;}
    if (review.warnings.length) {
      setConfirm({ title: reviewDialogTitle(review.warnings), message: reviewDialogMessage(review.warnings),
        label: 'Save anyway', cancelLabel: 'Go back', tone: 'primary', action: () => persist(next),
        onCancel: () => focusOn(review.warnings[0].id) });
      return;
    }
    persist(next);
  };
  /* Unlock is recorded in the target change history with a required reason;
     a lock may carry one (W9-01). null: did not start; a string: the server
     refused the reason (it stays on the dialog's field); true: finished. */
  const toggleLock = async (reason) => {
    if (!begin('lock')) return null;
    try {
      if (isLocked) await targetsApi.unlock(month, reason);else await targetsApi.lock(month, reason);
      toast.success(isLocked ? 'Unlocked' : 'Locked');invalidate();
      queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] });
    } catch (error) {
      const refused = reasonRefusal(error);
      if (refused) return refused;
      setFailure(getApiErrorMessage(error));
    } finally {finish();}
    return true;
  };
  const negCutHelp = NEG_CUT_HELP[cfg?.settings?.kitty_negative_basis] || NEG_CUT_HELP.fixed_pct;
  const sourceLabel = source === 'saved' ? null : source === 'last_month' ?
  `Pre-filled from ${prettyMonth(month)}'s previous month — review & Save` : 'Default template (owner spec) — review & Save';

  /* Read mode shows every value as text; the inputs appear only after Edit. */
  const optionLabel = (options, value, fallback = MISSING.target) => options.find((item) => item.v === value)?.label || (value ? String(value) : fallback);
  const catLabel = (value) => value ? MAIN_CATS.find((item) => item.v === value)?.label || value : 'All categories';
  const rateText = (rate, type) => isBlankValue(rate) ? MISSING.target : type === 'flat' ? rupees(rate) : `${plainNumber(rate)}%`;
  const pctText = (value) => isBlankValue(value) ? MISSING.target : `${plainNumber(value)}%`;
  const slabCount = cfg ? SLAB_HEADS.reduce((sum, head) => sum + (cfg.slabs[head.slug] || []).length, 0) : 0;
  const shareBasisUsed = cfg ? SLAB_BASIS_HEADS.some((head) => cfg.slabBasis[head] === 'showroom_share' && (cfg.slabs[head] || []).length > 0) : false;
  /* The tag bonus compares the numeric TAG ID with ≤ (9-Oct-2026: it was worded
     as a ₹ value below the threshold). A tag number is an ID: no ₹, no commas. */
  const tagNumberText = (value) => isBlankValue(value) ? MISSING.target : plainNumber(value).replace(/,/g, '');
  const bonusSentence = (row) => `${HEAD_LABEL[row.head_slug] || row.head_slug} · ${catLabel(row.main_category)}: +${pctText(row.bonus_pct)} on pieces with tag number up to ${tagNumberText(row.tag_threshold)}, from slab ${isBlankValue(row.min_tier) ? MISSING.target : plainNumber(row.min_tier)} up`;
  /* Kitty on bill as text. Its two cards are marked edited separately: the
     rule with its amounts, and the table of which rate a bill gets.
     billLoaded: the API sent a rule. A Super admin's draft is always a
     complete rule (the screen's pre-fill while the month has none). Anyone
     else's is the rule as the API sent it, or none at all (bill is null), so
     every read of it below allows for a missing part. */
  const billLoaded = cfg?.kittyBillLoaded === true;
  const bill = cfg && (canEditBill || billLoaded) ? cfg.kittyBill || null : null;
  const billEditing = Boolean(editing && canEditBill && bill);
  const billOn = bill?.enabled === true;
  /* As text, a rule the API sent shows its figures whether it is On or Off.
     The pre-fill of a month with no rule was never saved: in read mode it is
     the Off sentence and nothing else. */
  const billShown = Boolean(bill) && (billOn || billLoaded);
  /* Owner 10-Oct-2026 midday (spec section 13) and afternoon (spec section
     14): the shape the rule on screen is in. A Super admin's form is always
     by upsell % (startEditing). As text the rule is the stored one, in the
     shape it was saved in: a rule by upsell % reads its %, a rule saved as a
     multiple its multiple, and an old-method rule its share and what that
     share is a share of, the last two exactly as they always read. */
  const billShape = kittyBillShape(bill);
  const billPct = bill ? plainNumber(bill.min_upsell_pct, null) : null;
  const billMultiple = bill ? plainNumber(bill.min_multiple, null) : null;
  const billShare = bill ? plainNumber(bill.min_share_pct, null) : null;
  /* What an old-method share is a share of (owner 10-Oct-2026 morning). A
     rule saved before that choice existed carries no base and is on the
     final sale price, the way every such rule has been paid (kittyBillBase). */
  const billBaseKey = kittyBillBase(bill);
  const billBase = BILL_BASE[billBaseKey];
  /* The rule sentence of each shape. The % and the multiple are the numbers
     as saved (plainNumber): never rounded, so 33.33 never reads as 33. */
  const billRuleSentence = {
    upsell_pct: billPct == null ?
    'A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, reaches the minimum upsell %; that % is not set.' :
    `A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is ${billPct}% or more.`,
    upsell_multiple: billMultiple == null ?
    'A bill earns a flat amount when its invoice amount reaches the minimum multiple of the SLS amount paid on it; that multiple is not set.' :
    `A bill earns a flat amount when its invoice amount is ${billMultiple} times the SLS amount paid on it, or more.`,
    discount_share: billShare == null ?
    `A bill earns a flat amount when Kitty (SLS + Draw discount) reaches the minimum share of ${billBase.of}; that share is not set.` :
    `A bill earns a flat amount when Kitty (SLS + Draw discount) is ${billShare}% or more of ${billBase.of}.` };
  const billSentence = !billOn ? 'Off — no per-bill Kitty incentive this month.' : billRuleSentence[billShape];
  /* Under the summary tile's "On": the rule in a few words, in its shape. */
  const billRuleCaption = {
    upsell_pct: billPct == null ? 'Upsell % not set' : `Upsell ≥ ${billPct}%`,
    upsell_multiple: billMultiple == null ? 'Multiple not set' : `Bill ≥ ${billMultiple} × SLS`,
    discount_share: billShare == null ? 'Min share not set' : `≥ ${billShare}% of ${billBase.tile}` };
  const billTileCaption = !billOn ? undefined : billRuleCaption[billShape];
  const billAmount = (rate, empty = NOT_SET) => rupees(bill?.[`amount_${rate}`], empty);
  const billPaidAs = (rate) => typeof rate === 'string' && rate ? `${BILL_RATE_LABEL[rate] || rate} · ${billAmount(rate, 'amount not set')}` : NOT_SET;
  const savedBill = baseline?.kittyBill;
  /* The shape of the month's STORED rule, when it is not yet an upsell %:
     the note above the cards says which older shape it is in, and says what
     saving does once a Super admin's Edit has turned the draft into a rule
     by upsell %. The baseline is the rule as loaded; the draft may already
     have moved, so the note's multiple is read from the baseline too. */
  const billStoredShape = baseline?.kittyBillLoaded === true ? kittyBillShape(savedBill) : null;
  const billStoredNote = billStoredShape === 'discount_share' ? BILL_OLD_METHOD_NOTE :
  billStoredShape === 'upsell_multiple' ? billMultipleNote(plainNumber(savedBill.min_multiple, null)) : null;
  const billRuleEdited = Boolean(billEditing && incentiveFingerprint({ ...bill, mix: null }) !== incentiveFingerprint({ ...savedBill, mix: null }));
  const billMixEdited = Boolean(billEditing && incentiveFingerprint(bill.mix) !== incentiveFingerprint(savedBill?.mix));
  const gateSentence = (row) => {
    const metric = optionLabel(GATE_METRICS, row.gate_metric);
    const category = row.gate_metric === 'store_category_sale' ? ` (${catLabel(row.gate_category)})` : '';
    const slabs = isBlankValue(row.slabs_down) ? MISSING.target : plainNumber(row.slabs_down);
    const head = HEAD_LABEL[row.head_slug] || row.head_slug;
    return (row.direction || 'down') === 'up' ?
    `${metric}${category} ≥ ${pctText(row.threshold_pct)} → ${head} climbs ${slabs} slab${Number(row.slabs_down) === 1 ? '' : 's'}` :
    `${metric}${category} below ${pctText(row.threshold_pct)} → ${head} drops ${slabs} slab${Number(row.slabs_down) === 1 ? '' : 's'}`;
  };

  return (
    <Surface className={`tgx tgs rso-incentive-editor${editing ? '' : ' tgs-readonly'}`} themeControl={false}>
      <PageHeader
        title="Set RSO Incentive"
        subtitle="Monthly slabs per head, tag bonuses, gates, Kitty on bill and special tag rates."
        primary={isAdmin && !editing ?
        <span ref={editingRef}><Button label="Edit" onClick={startEditing} disabled={!cfg || busy} /></span> :
        null}
        secondary={
        <>
            {/* UIA-16: the achievement dashboard directly, carrying the month
              being edited — /targets redirects without the query string. */}
            <Button label="Dashboard" variant="ghost" onClick={() => leaveTo(`/sales/achievement?month=${month}`)} />
            <Button label="RSO targets" variant="ghost" onClick={() => leaveTo(`/targets/set/rso?month=${month}`)} />
          </>
        } />
      <form ref={formRef} onSubmit={onSave} noValidate className="rso-incentive-form tgx" aria-busy={busy || undefined}>
        <TargetMonthFilter month={month} max={currentMonth()} disabled={busy}
        onChange={(value) => {if (value && value !== month) requestLeave(() => onMonthChange(value));}} />
        <div className="tgs-top">
          <MonthStatus scheme={scheme} isLocked={isLocked}>
            {sourceLabel && cfg ? <Badge label={source === 'last_month' ? 'From last month' : 'Template'} tone="warning" /> : null}
            {dirty ? <span role="status"><Badge label="Unsaved changes" tone="warning" /></span> : null}
          </MonthStatus>
          <div className="tgs-actions" data-phone-row="">
            <Button label="Refresh config" variant="ghost" size="sm" onClick={cfgQ.refetch} disabled={busy || cfgQ.isFetching} />
            {isAdmin && !editing && <Button label={
            isLocked ? 'Unlock' : 'Lock month'} variant="secondary" size="sm" onClick={() => reasonPrompt.open({ title: isLocked ? 'Unlock this month?' : 'Lock this month?', message: `${prettyMonth(month)} target configuration will be ${isLocked ? 'unlocked' : 'locked'}. Admin amendment permissions remain unchanged.`, label: isLocked ? 'Unlock' : 'Lock month', required: isLocked, run: toggleLock })} disabled={!cfg || operation === 'lock'} />}
          </div>
        </div>

        {cfg ?
        <SummaryStrip
          label={`RSO incentive summary · ${prettyMonth(month)}`}
          items={[
          { key: 'periods', label: 'Kitty periods', value: isBlankValue(cfg.settings.kitty_periods_count) ? null : plainNumber(cfg.settings.kitty_periods_count), missing: isBlankValue(cfg.settings.kitty_periods_count) ? MISSING.target : undefined, caption: Number(cfg.settings.kitty_periods_count) > 1 ? 'windows a month' : 'whole month' },
          { key: 'cut', label: 'Negative cut', value: isBlankValue(cfg.settings.kitty_negative_deduct_pct) ? null : pctText(cfg.settings.kitty_negative_deduct_pct), missing: isBlankValue(cfg.settings.kitty_negative_deduct_pct) ? MISSING.target : undefined, caption: NEG_BASIS_SHORT[cfg.settings.kitty_negative_basis] || NEG_BASIS_SHORT.fixed_pct },
          { key: 'slabs', label: 'Slabs', value: String(slabCount), caption: `over ${SLAB_HEADS.length} heads` },
          { key: 'bonus', label: 'Tag bonuses', value: String(cfg.tagBonuses.length) },
          { key: 'gates', label: 'Gates', value: String(cfg.gates.length) },
          /* No rule at all is "Not set", never "Off": Off is a rule that was switched off.
             The caption is the rule in its shape: "Upsell ≥ 50%" by upsell %; "Bill ≥ 2 × SLS" for a
             rule saved as a multiple; on the old method its share and what that is a share of
             ("of MRP" or "of final price"). */
          bill ?
          { key: 'bill', label: 'Kitty on bill', value: billOn ? 'On' : 'Off', caption: billTileCaption } :
          { key: 'bill', label: 'Kitty on bill', value: null, missing: NOT_SET },
          { key: 'special', label: 'Special tags', value: String(cfg.specialTags.length) }]
          } /> :
        null}

        {failure && <p ref={failureRef} className="rso-incentive-feedback tgx-feedback" role="alert" tabIndex={-1}>{failure}</p>}
        {hold && <p className="tgx-status-note" role="status">{hold}</p>}
        {cfgQ.backgroundError && <p className="tgx-status-note" role="status">Refresh failed. Your visible configuration and draft are retained.</p>}
        {serverChanged && <div className="tgx-feedback" role="alert">
            <p>The saved configuration changed while you were editing. Your draft is retained. Review the latest configuration before saving.</p>
            <Button label="Load latest configuration" variant="secondary" onClick={() => requestLeave(discard)} disabled={busy} />
          </div>}
        {sourceLabel && cfg && <Banner tone="info" title={sourceLabel} />}
        {isLocked && cfg && <Banner tone="info" title="This month is locked" body={isAdmin ? 'You can still amend as an admin (Edit).' : 'Ask an admin to unlock.'} />}
        <div className={!cfg && !cfgQ.error ? 'rso-incentive-state' : 'tgs-stack'} aria-busy={loading || undefined}>
          {!cfg && !cfgQ.error ? <SkeletonRows count={8} /> : null}
          {!cfg && cfgQ.error ?
          <Banner
            tone="danger"
            title="Could not load incentive configuration"
            body="Try again to review this month's settings."
            action={<Button label="Try again" variant="secondary" onClick={cfgQ.refetch} disabled={cfgQ.isFetching} />} /> :
          null}
          {cfg ?
          <>
              {/* Kitty settings — negative-value cut + dynamic periods */}
              <Section id="tgx-inc-negcut" title="Kitty — negative cut & periods" sub={prettyMonth(month)}>
                <div className="tgs-card">
                  <div className="tgs-card__body">
                    {editing ?
                  <div className="tgs-fields">
                        {selectField('Negative cut basis', cfg.settings.kitty_negative_basis || 'fixed_pct', NEG_BASIS.map((item) => ({ value: item.v, label: item.label })), (value) => setSetting({ kitty_negative_basis: value }))}
                        {numberField('inc-negative-cut', 'Deduct % of negative', cfg.settings.kitty_negative_deduct_pct, (value) => setSetting({ kitty_negative_deduct_pct: value }), { min: 0, help: negCutHelp })}
                        {numberField('inc-periods', 'Kitty periods', cfg.settings.kitty_periods_count, (value) => setSetting({ kitty_periods_count: value }), { step: 1, min: 1, max: 10, help: '1 = whole month' })}
                      </div> :
                  <div className="tgs-fields">
                        <ReadValue label="Negative cut basis">{optionLabel(NEG_BASIS, cfg.settings.kitty_negative_basis || 'fixed_pct')}</ReadValue>
                        <ReadValue label="Deduct % of negative" missing={isBlankValue(cfg.settings.kitty_negative_deduct_pct)}>
                          <span id="inc-negative-cut">{pctText(cfg.settings.kitty_negative_deduct_pct)}</span>
                        </ReadValue>
                        <ReadValue label="Kitty periods" missing={isBlankValue(cfg.settings.kitty_periods_count)}>
                          <span id="inc-periods">{isBlankValue(cfg.settings.kitty_periods_count) ? MISSING.target : `${plainNumber(cfg.settings.kitty_periods_count)}${Number(cfg.settings.kitty_periods_count) === 1 ? ' (whole month)' : ' windows'}`}</span>
                        </ReadValue>
                      </div>
                  }
                    <details className="rso-incentive-help"><summary>How negative cuts and periods work</summary><p className="tgs-note">
                      If an RSO's kitty net value (new − pre-matured) turns <strong>negative</strong>, this % of the negative amount is deducted from their incentive. (Editable every month — 10, 2, …)
                      <br />
                      <strong>Periods:</strong> 1 = one target for the whole month (default). 2/3/4… = the month splits into that many day-windows
                      (e.g. July with 3 → 1–10, 11–20, 21–31), each with target = monthly kitty target ÷ periods. Each window picks its own slab
                      from its GROSS ach% and pays out on its NET; month-end gates (collection / showroom kitty) shift every window together.
                      RSO only — SM/FM/Other stay monthly.
                      <br />
                      <strong>Negative cut basis:</strong> <em>Fixed %</em> = every negative window is cut at the % above (old behaviour).
                      <em> Previous period's slab %</em> = a negative window is cut at the rate of the nearest <strong>earlier window that
                      actually paid</strong> — e.g. 1–10 earned 8%, then 11–20 goes ₹−84,000 → cut = 8% (not the fixed %). A window that
                      paid ₹0 (no business) is skipped, and if no earlier window paid at all (e.g. 1–10 itself is negative) the fixed % above
                      is used. Same month only — no carry-over from the previous month. Needs periods ≥ 2.
                      <br />
                      <em>Carry to next cycle, cut on last</em> = a cycle <strong>before the last</strong> whose
                      <strong> Final Value</strong> (New Value − PreMature + Old Cycle Premature) is negative pays ₹0 and is not
                      cut: that negative becomes the next cycle's <strong>Old Cycle Premature</strong>. A positive Final Value is paid
                      at the slab its New Value ÷ cycle target reaches. On the <strong>last cycle</strong> a negative Final Value is
                      cut at the Deduct % above: Final Value × Deduct %, the carried negative included. E.g. at 10%: 1–10 ends at
                      ₹−2,000 → ₹0, carried; 11–20 is ₹12,000 − ₹16,000 − ₹2,000 = ₹−6,000 → ₹0, carried; 21–31 is ₹2,000 − ₹5,000
                      − ₹6,000 = ₹−9,000 → cut 10% of ₹9,000 = −₹900. Had 21–31 ended positive, it would be paid at its slab and
                      nothing cut. Nothing crosses the month; the next month starts from 0. With 1 period the month is the last
                      cycle: a negative month is cut at the Deduct %.
                    </p></details>
                  </div>
                </div>
              </Section>

              {/* Slab ladders: one card per head, one table row per slab */}
              <Section id="tgx-inc-slabs" title="Incentive slabs" sub={shareBasisUsed ? '≥ achievement or showroom share % → rate' : '≥ achievement % → rate'}>
                <div className="tgs-grid tgs-grid--wide">
                  {SLAB_HEADS.map((head) => {
                  const rows = cfg.slabs[head.slug] || [];
                  /* Diamond and Antique carry the "Slab picked by" choice, and
                     every name of their threshold follows it (owner 9-Oct-2026).
                     Kitty and Collection have no choice: basis is undefined.
                     The choice is stored on the head's slab rows, so it is
                     offered once the head has a slab: with none there is
                     nothing to pick, and nowhere for the choice to be saved. */
                  const basis = cfg.slabBasis[head.slug];
                  const threshold = basis === 'showroom_share' ? 'Showroom share' : 'Achievement';
                  const edited = editing && (JSON.stringify(rows) !== JSON.stringify(baseline?.slabs?.[head.slug] || []) || basis !== baseline?.slabBasis?.[head.slug]);
                  return (
                    <TargetCard
                      key={head.slug}
                      id={`tgs-inc-slab-${head.slug}`}
                      className={edited ? 'is-edited' : ''}
                      title={head.label}
                      headlineLabel="Slabs"
                      headline={rows.length ? String(rows.length) : 'None'}
                      headlineMissing={!rows.length}
                      badges={edited ? <EditedBadge edited /> : null}>
                        {basis && rows.length ?
                      <div className="tgs-fields">
                            {editing ?
                        selectField('Slab picked by', basis, SLAB_BASIS.map((item) => ({ value: item.v, label: item.label })), (value) => setBasis(head.slug, value), ro, false,
                        { ariaLabel: `${head.label} slab picked by`, help: basisHint(head.slug, basis) }) :
                        <ReadValue label="Slab picked by">{optionLabel(SLAB_BASIS, basis)}</ReadValue>}
                          </div> :
                      null}
                        {rows.length === 0 ? <p className="tgs-empty">No slabs configured for this head.</p> : editing ?
                      <table className="tgs-tiers">
                            <caption className="ax-sr">{`${head.label} slabs`}</caption>
                            <thead>
                              <tr>
                                <th scope="col" className="tgs-tiers__n">Slab</th>
                                <th scope="col">{`≥ ${threshold} %`}</th>
                                <th scope="col">Rate</th>
                                <th scope="col">Type</th>
                                <th scope="col" className="tgs-tiers__act"><span className="ax-sr">Remove</span></th>
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((row, index) =>
                          <tr key={index}>
                                  <td className="tgs-tiers__n">{`Slab ${index + 1}`}</td>
                                  <td data-label={`≥ ${threshold} %`}>
                                    {numberField(`inc-slab-${head.slug}-${index}-threshold`, `${head.label} slab ${index + 1} ≥ ${threshold.toLowerCase()} %`, row.threshold_pct, (value) => setSlab(head.slug, index, { threshold_pct: value }), { labelHidden: true })}
                                  </td>
                                  <td data-label="Rate">
                                    {numberField(`inc-slab-${head.slug}-${index}-rate`, `${head.label} slab ${index + 1} rate`, row.rate, (value) => setSlab(head.slug, index, { rate: value }), { labelHidden: true })}
                                  </td>
                                  <td data-label="Type">
                                    {selectField(`${head.label} slab ${index + 1} rate type`, row.rate_type, units, (value) => setSlab(head.slug, index, { rate_type: value }), ro, true)}
                                  </td>
                                  <td className="tgs-tiers__act">
                                    <Button label="Remove" aria-label={`Remove ${head.slug} slab ${index + 1}`} variant="ghost" size="sm" onClick={() => rmSlab(head.slug, index)} disabled={busy} />
                                  </td>
                                </tr>
                          )}
                            </tbody>
                          </table> :
                      /* Read mode: the engine's order (ascending threshold,
                         the highest threshold met pays), rates exactly as saved. */
                      <table className="tgs-tiers tgs-tiers--read">
                            <caption className="ax-sr">{`${head.label} slabs`}</caption>
                            <thead>
                              <tr>
                                <th scope="col" className="tgs-tiers__n">Slab</th>
                                <th scope="col">{`≥ ${threshold}`}</th>
                                <th scope="col">Rate</th>
                              </tr>
                            </thead>
                            <tbody>
                              {slabsByThreshold(rows).map(({ row, index }, rank) =>
                          <tr key={index}>
                                  <td className="tgs-tiers__n">{`Slab ${rank + 1}`}</td>
                                  <td data-label={`≥ ${threshold}`} className="tgs-tiers__fig">{isBlankValue(row.threshold_pct) ? MISSING.target : `≥ ${plainNumber(row.threshold_pct)}%`}</td>
                                  <td data-label="Rate" className="tgs-tiers__fig">{rateText(row.rate, row.rate_type)}{row.rate_type === 'flat' || isBlankValue(row.rate) ? '' : ` ${RATE_OF[head.slug]}`}</td>
                                </tr>
                          )}
                            </tbody>
                          </table>
                      }
                        {rows.length > 1 ? <p className="tgs-note">{editing ? 'Slabs are put in threshold order when you save.' : 'Slabs apply from the highest threshold met.'}</p> : null}
                        {editing ? <div><Button label={`Add ${head.slug} slab`} variant="secondary" size="sm" onClick={() => addSlab(head.slug)} disabled={busy} /></div> : null}
                      </TargetCard>);

                })}
                </div>
                <details className="rso-incentive-help"><summary>How incentive slabs work</summary><p className="tgs-note">
                  “≥ X% → Y” = at/above X% achievement, pay Y (% of value, or flat ₹). Lowest row (≥0%) is the below-target floor.
                  For Diamond and Antique, <strong>Slab picked by</strong> can be <em>Showroom share %</em> instead: X is then the showroom's sale of
                  that category ÷ the showroom's total sale (the RSO's own target plays no part), and the % is still paid on the RSO's own sale.
                </p></details>
              </Section>

              {/* Tag bonuses. Worded as a tag NUMBER (9-Oct-2026): the engine pays the
                  bonus on pieces whose numeric TAG ID is at or below the threshold; it
                  never was a ₹ value. The saved field is still tag_threshold. */}
              <Section
              id="tgx-inc-bonus"
              title="Tag-number bonus"
              sub={`${cfg.tagBonuses.length} rule${cfg.tagBonuses.length === 1 ? '' : 's'}`}
              right={editing && <Button label="Add bonus" variant="secondary" size="sm" onClick={addBonus} disabled={busy} />}>
                {cfg.tagBonuses.length === 0 ? <p className="tgs-empty">No tag bonuses configured.</p> :
              <div className="tgs-grid tgs-grid--wide">{cfg.tagBonuses.map((row, index) =>
                <TargetCard key={index} id={`tgs-inc-bonus-${index}`} title={`Bonus ${index + 1}`}
                headlineLabel="Bonus" headline={pctText(row.bonus_pct)} headlineMissing={isBlankValue(row.bonus_pct)}>
                      {editing ?
                  <div className="tgs-fields">
                          {selectField(`Bonus ${index + 1} head`, row.head_slug, heads, (value) => setBonus(index, { head_slug: value }))}
                          {selectField(`Bonus ${index + 1} main category`, row.main_category || '', categories(row.main_category), (value) => setBonus(index, { main_category: value }))}
                          {numberField(`inc-bonus-${index}-threshold`, 'Tag number up to', row.tag_threshold, (value) => setBonus(index, { tag_threshold: value }))}
                          {numberField(`inc-bonus-${index}-rate`, 'Bonus %', row.bonus_pct, (value) => setBonus(index, { bonus_pct: value }))}
                          {numberField(`inc-bonus-${index}-tier`, 'From slab number', row.min_tier, (value) => setBonus(index, { min_tier: value }), { step: 1, min: 1 })}
                          <div className="tgs-field-end"><Button label="Remove bonus" aria-label={`Remove bonus ${index + 1}`} variant="ghost" size="sm" onClick={() => rmBonus(index)} disabled={busy} /></div>
                        </div> :
                  <p className="tgs-sentence">{bonusSentence(row)}</p>}
                    </TargetCard>
                )}</div>
              }
                <details className="rso-incentive-help"><summary>How tag bonuses work</summary><p className="tgs-note">Extra % on pieces whose tag number is at or below the threshold (e.g. Diamond +0.50% on tag numbers up to 40000), applied from the given slab upward.</p></details>
              </Section>

              {/* Gates */}
              <Section
              id="tgx-inc-gates"
              title="Gates (slab shifts)"
              sub={`${cfg.gates.length} rule${cfg.gates.length === 1 ? '' : 's'}`}
              right={editing && <Button label="Add gate" variant="secondary" size="sm" onClick={addGate} disabled={busy} />}>
                {cfg.gates.length === 0 ? <p className="tgs-empty">No gates configured.</p> :
              <div className="tgs-grid tgs-grid--wide">{cfg.gates.map((row, index) =>
                <TargetCard key={index} id={`tgs-inc-gate-${index}`} title={`Gate ${index + 1}`}
                headlineLabel={(row.direction || 'down') === 'up' ? 'Climbs' : 'Drops'}
                headline={isBlankValue(row.slabs_down) ? MISSING.target : `${plainNumber(row.slabs_down)} slab${Number(row.slabs_down) === 1 ? '' : 's'}`}
                headlineMissing={isBlankValue(row.slabs_down)}>
                      {editing ?
                  <div className="tgs-fields">
                          {selectField(`Gate ${index + 1} head`, row.head_slug, heads, (value) => setGate(index, { head_slug: value }))}
                          {selectField(`Gate ${index + 1} metric`, row.gate_metric, GATE_METRICS.map((item) => ({ value: item.v, label: item.label })), (value) => setGate(index, { gate_metric: value }))}
                          {selectField(`Gate ${index + 1} category`, row.gate_category || '', categories(row.gate_category), (value) => setGate(index, { gate_category: value }), ro || row.gate_metric !== 'store_category_sale')}
                          {selectField(`Gate ${index + 1} direction`, row.direction || 'down', GATE_DIRECTIONS.map((item) => ({ value: item.v, label: item.label })), (value) => setGate(index, { direction: value }))}
                          {numberField(`inc-gate-${index}-threshold`, '% threshold', row.threshold_pct, (value) => setGate(index, { threshold_pct: value }))}
                          {numberField(`inc-gate-${index}-slabs`, 'Slabs to shift', row.slabs_down, (value) => setGate(index, { slabs_down: value }), { step: 1, min: 1 })}
                          <div className="tgs-field-end"><Button label="Remove gate" aria-label={`Remove gate ${index + 1}`} variant="ghost" size="sm" onClick={() => rmGate(index)} disabled={busy} /></div>
                        </div> :
                  <p className="tgs-sentence">{gateSentence(row)}</p>}
                    </TargetCard>
                )}</div>
              }
                <details className="rso-incentive-help"><summary>How gates shift slabs</summary><p className="tgs-note">
                  Read each row — <strong>Down</strong>: “if the <strong>metric</strong> is below its <strong>%</strong>, that <strong>head</strong> drops that many slabs.”
                  <strong> Up</strong>: “if the metric is at or above the %, it climbs that many slabs” (capped at the top slab).
                  Example: store total sale &lt; 80% → Diamond &amp; Antique drop one slab; Collection ≥ 100% (Up rule) → Kitty climbs one.
                  In kitty periods mode the up/down shift applies to <strong>all periods together</strong>.
                </p></details>
              </Section>

              {/* Kitty on bill (owner 9-Oct-2026): a flat ₹ per qualifying sale bill.
                  Two cards: the rule with its amounts, and which rate a bill gets.
                  Only a Super admin changes it: for anyone else both cards stay as
                  text while the rest of the page is edited, under a note that says
                  so, and a month with no rule says so instead of "Off" (on a plain card: the
                  sunken look is for a rule that was switched off). As text, a rule
                  the API sent shows its amounts and table whether it is On or Off;
                  the screen's pre-fill for a month with no rule was never saved, so
                  in read mode it is the Off sentence and nothing else.
                  Owner 10-Oct-2026 midday (spec 13.4): the form is the new method
                  only, six fields, where "Min Kitty share %" and "Bill value from"
                  were. Owner 10-Oct-2026 afternoon (spec 14.6): its second field
                  is "Min upsell %", the owner's own formula under it, where the
                  release of midday had "Min bill ÷ SLS". It is the same component
                  with the same options, so the row of controls stays as it was.
                  As text the section shows what is STORED. A rule by upsell %
                  reads its sentence and its six values. A rule saved as a
                  multiple, and a rule still on the old method, each read exactly
                  as they always did, under a note that says which it is; once a
                  Super admin's Edit has turned the draft into a rule by upsell %,
                  that note says what saving does. */}
              <Section id="tgx-inc-bill" title="Kitty on bill" sub="Flat ₹ per qualifying sale bill">
                {canEditBill ? null : <p className="tgs-note">Only a Super admin can change this section.</p>}
                {billStoredNote ? <p className="tgs-note">{billEditing ? BILL_STORES_NOTE : billStoredNote}</p> : null}
                {/* tgs-readonly gives the text table its read spacing here while the page itself is in edit mode. */}
                <div className={`tgs-grid tgs-grid--wide${editing && !billEditing ? ' tgs-readonly' : ''}`}>
                  <TargetCard
                    id="tgs-inc-bill-rule"
                    className={`${billRuleEdited ? 'is-edited' : ''}${billOn || !bill ? '' : ' is-off'}`}
                    title="Rule and amounts"
                    headlineLabel="Rule"
                    headline={bill ? billOn ? 'On' : 'Off' : NOT_SET}
                    headlineMissing={!bill}
                    badges={billRuleEdited ? <EditedBadge edited /> : null}>
                    {billEditing ?
                  <div className="tgs-fields">
                        {selectField('Rule', billOn ? 'on' : 'off', BILL_RULE.map((item) => ({ value: item.v, label: item.label })), (value) => setBill({ enabled: value === 'on' }))}
                        {numberField('inc-bill-upsell', BILL_UPSELL_LABEL, bill.min_upsell_pct, (value) => setBill({ min_upsell_pct: value }), { min: 0, placeholder: NOT_SET, help: BILL_UPSELL_FORMULA })}
                        {numberField('inc-bill-amount-gold_plain', 'Gold Plain bill ₹', bill.amount_gold_plain, (value) => setBill({ amount_gold_plain: value }), { min: 0, placeholder: NOT_SET, help: 'Also any other bill' })}
                        {numberField('inc-bill-amount-antique', 'Antique bill ₹', bill.amount_antique, (value) => setBill({ amount_antique: value }), { min: 0, placeholder: NOT_SET })}
                        {numberField('inc-bill-amount-diamond', 'Diamond bill ₹', bill.amount_diamond, (value) => setBill({ amount_diamond: value }), { min: 0, placeholder: NOT_SET })}
                        {selectField('Others items', bill.others_as, BILL_OTHERS.map((item) => ({ value: item.v, label: item.label })), (value) => setBill({ others_as: value }))}
                      </div> :
                  !bill ?
                  <p className="tgs-sentence">Not set up. A Super admin sets this rule.</p> :
                  <>
                        <p className="tgs-sentence">{billSentence}</p>
                        {billShown ?
                    <div className="tgs-fields">
                          <ReadValue label="Rule">{billOn ? 'On' : 'Off'}</ReadValue>
                          {billShape === 'upsell_pct' ?
                      <ReadValue label={BILL_UPSELL_LABEL} missing={billPct == null}>
                              <span id="inc-bill-upsell">{billPct == null ? NOT_SET : `${billPct}%`}</span>
                            </ReadValue> :
                      billShape === 'upsell_multiple' ?
                      <ReadValue label={BILL_MULTIPLE_LABEL} missing={billMultiple == null}>
                              <span id="inc-bill-multiple">{billMultiple == null ? NOT_SET : billMultiple}</span>
                            </ReadValue> :
                      <>
                              <ReadValue label="Min Kitty share %" missing={billShare == null}>
                                <span id="inc-bill-share">{billShare == null ? NOT_SET : `${billShare}%`}</span>
                              </ReadValue>
                              <ReadValue label="Bill value from">{billBase.label}</ReadValue>
                            </>}
                          {KITTY_BILL_CLASSES.map((rate) =>
                      <ReadValue key={rate} label={`${BILL_RATE_LABEL[rate]} bill ₹`} missing={plainNumber(bill[`amount_${rate}`], null) == null}>
                              <span id={`inc-bill-amount-${rate}`}>{billAmount(rate)}</span>
                            </ReadValue>
                      )}
                          <ReadValue label="Others items">{optionLabel(BILL_OTHERS, bill.others_as, NOT_SET)}</ReadValue>
                        </div> :
                    null}
                      </>}
                  </TargetCard>
                  {billEditing || billShown ?
                <TargetCard
                  id="tgs-inc-bill-mix"
                  className={`${billMixEdited ? 'is-edited' : ''}${billOn ? '' : ' is-off'}`}
                  title="Which rate a bill gets"
                  badges={billMixEdited ? <EditedBadge edited /> : null}>
                      {/* Editing, a narrow card stacks each row so the select keeps the
                          room to show its amount; read mode is two short columns of text. */}
                      <table className={billEditing ? 'tgs-tiers' : 'tgs-tiers tgs-tiers--read tgs-tiers--keep'}>
                        <caption className="ax-sr">Which rate a bill gets</caption>
                        <thead>
                          <tr>
                            <th scope="col">Items on the bill</th>
                            <th scope="col">Paid as</th>
                          </tr>
                        </thead>
                        <tbody>
                          {KITTY_BILL_MIXES.map((mix) =>
                      <tr key={mix}>
                              <th scope="row" className="tgs-tiers__head">{BILL_MIX_LABEL[mix]}</th>
                              {billEditing ?
                        <td data-label="Paid as" className="tgs-tiers__wide">
                                  {selectField(`${BILL_MIX_LABEL[mix]} paid as`, bill.mix[mix], KITTY_BILL_CLASSES.map((rate) => ({ value: rate, label: billPaidAs(rate) })), (value) => setBillMix(mix, value), ro, true)}
                                </td> :
                        <td data-label="Paid as" className="tgs-tiers__fig">{billPaidAs(bill.mix?.[mix])}</td>}
                            </tr>
                      )}
                        </tbody>
                      </table>
                    </TargetCard> :
                null}
                </div>
                {/* Rewritten for the new method (owner 10-Oct-2026 midday) and again for the upsell % (owner
                    10-Oct-2026 afternoon, spec 14.6). The example is two of the ten rows the owner sent from
                    the Payment-Wise Collection report (CHK, 2-Oct-2026), invoices 6851 and 6874, worked in
                    the owner's formula: (84,930 − 40,000) ÷ 84,930 is 52.90%, cut to two decimals. A bill
                    is one showroom + bill number, the owner's words that afternoon ("chk me bhi bill number
                    6085 hoga to dlk me bhi"). A line of text here must break between two words: a break
                    next to a tag would join the words on either side of it.
                    Two lines a reviewer asked for at midday. While the month's stored rule is not yet an
                    upsell % and the section reads as text, the block first says that it explains the rule
                    the form offers, not the one that month is paid on (BILL_HELP_OLD_METHOD on the old
                    method, BILL_HELP_MULTIPLE for a rule saved as a multiple). And it says where the RSOs
                    of a bill come from: its sale lines (spec 13.2), never the report's own Rso_name
                    column, which can name one RSO on a bill that two sold on. */}
                <details className="rso-incentive-help"><summary>How Kitty on bill works</summary><p className="tgs-note">
                  {billStoredNote && !billEditing ? <>{billStoredShape === 'discount_share' ? BILL_HELP_OLD_METHOD : BILL_HELP_MULTIPLE}<br /></> : null}
                  A <strong>bill</strong> is one showroom + bill number, so the same number in two showrooms is two bills. Its <strong>SLS amount</strong> and its <strong>invoice amount</strong> come from
                  the Payment-Wise Collection report (its columns SLS and Invoice_Amt). Its <strong>upsell %</strong> is {BILL_UPSELL_FORMULA}, and the bill qualifies when that is <strong>{BILL_UPSELL_LABEL}</strong> or more.
                  At 50: SLS ₹40,000 on a bill of ₹84,930 is an upsell of ₹44,930, 52.90%, and qualifies; SLS ₹54,321 on a bill of ₹54,321 is 0% and does not. A bill with no SLS amount is not counted.
                  <br />
                  The rate (Gold Plain, Diamond or Antique) comes from the sale lines of the same showroom and bill number and the table “Which rate a bill gets”.
                  The RSOs who sold on the bill come from those sale lines too, not from the report's Rso_name column.
                  A bill with SLS whose sale lines are not found pays nobody.
                  <br />
                  A qualifying bill earns <strong>one</strong> amount (see “Which rate a bill gets”). It is shared equally between the RSOs who sold on that bill:
                  when two RSOs sold on a bill that earns ₹25, each gets ₹12.50. People on the bill who are not RSOs are not counted.
                  Like every other head, the amount is scaled by the scorecard payout %.
                </p></details>
              </Section>

              {/* Special tag incentives (CSV) */}
              <Section
              id="tgx-inc-special"
              title="Special tag incentives"
              sub={`${cfg.specialTags.length} tag${cfg.specialTags.length === 1 ? '' : 's'}`}
              right={
              <div className="tgs-actions" data-phone-row="">
                    <Button label="CSV template" variant="ghost" size="sm" onClick={dlTemplate} />
                    {cfg.specialTags.length > 0 && <Button label="Download current" variant="ghost" size="sm" onClick={dlCurrent} />}
                    {editing &&
                <>
                        <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" hidden onChange={onUploadSpecial} />
                        <Button label="Upload CSV" variant="ghost" size="sm" onClick={() => fileRef.current?.click()} disabled={busy || operation === 'import'} />
                        <Button label="Add tag" variant="ghost" size="sm" onClick={addSpecial} disabled={busy} />
                        {cfg.specialTags.length > 0 && <Button label="Clear all" variant="ghost" size="sm" className="tgx-btn-danger" onClick={() => setConfirm({ title: 'Clear special tag draft?', message: `${cfg.specialTags.length} tags will be removed from this draft. Save the month to apply this change.`, label: 'Clear draft tags', action: () => {upd((next) => {next.specialTags = [];});setSpecialPage(1);} })} disabled={busy} />}
                      </>
                }
                  </div>
              }>
                {!specialPageRows.length ?
              <p className="tgs-empty">Upload a file to review special tag rates, or add a row while editing.</p> :
              <>
                    <div className="tgs-card tgs-card--flat">
                      <div className="tgs-card__body">
                        <table className="tgs-tiers">
                          <caption className="ax-sr">Special tag rates</caption>
                          <thead>
                            <tr>
                              <th scope="col" className="tgs-tiers__n">#</th>
                              <th scope="col">Main category</th>
                              <th scope="col">Tag ID</th>
                              <th scope="col">Rate</th>
                              {editing ? <th scope="col">Type</th> : null}
                              {editing ? <th scope="col" className="tgs-tiers__act"><span className="ax-sr">Remove</span></th> : null}
                            </tr>
                          </thead>
                          <tbody>
                            {specialPageRows.map((row) =>
                        <tr key={row.index}>
                                <td className="tgs-tiers__n">{row.index + 1}</td>
                                <td data-label="Main category">
                                  {editing ?
                            selectField(`Tag ${row.index + 1} main category`, row.main_category || '', categories(row.main_category), (value) => setSpecial(row.index, { main_category: value }), ro, true) :
                            catLabel(row.main_category)}
                                </td>
                                <td data-label="Tag ID">
                                  {editing ?
                            <TextField
                              id={`inc-special-${row.index}-tag`}
                              aria-label={`Special tag ${row.index + 1} ID`}
                              value={row.tag_id}
                              disabled={ro}
                              error={errors[`inc-special-${row.index}-tag`]}
                              onChange={clearError(`inc-special-${row.index}-tag`, (value) => setSpecial(row.index, { tag_id: value }))} /> :
                            <span className="tgs-tiers__fig">{row.tag_id || MISSING.noData}</span>}
                                </td>
                                <td data-label="Rate">
                                  {editing ?
                            numberField(`inc-special-${row.index}-rate`, `Special tag ${row.index + 1} rate`, row.rate, (value) => setSpecial(row.index, { rate: value }), { labelHidden: true }) :
                            <span className="tgs-tiers__fig">{rateText(row.rate, row.rate_type)}</span>}
                                </td>
                                {editing ?
                          <td data-label="Type">
                                    {selectField(`Special tag ${row.index + 1} rate type`, row.rate_type, units, (value) => setSpecial(row.index, { rate_type: value }), ro, true)}
                                  </td> :
                          null}
                                {editing ?
                          <td className="tgs-tiers__act">
                                    <Button label="Remove" aria-label={`Remove special tag ${row.index + 1}`} variant="ghost" size="sm" disabled={busy} onClick={() => rmSpecial(row.index)} />
                                  </td> :
                          null}
                              </tr>
                        )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    <Pager
                  page={specialPage}
                  pages={Math.ceil(cfg.specialTags.length / PAGINATION_PAGE_SIZE)}
                  records={cfg.specialTags.length}
                  onGo={setSpecialPage} />
                  </>
              }
                <details className="rso-incentive-help"><summary>How special tag rates work</summary><p className="tgs-note">
                  These tags earn their <strong>own</strong> rate instead of the slab (their value is removed from the slab base). Example: of ₹10 lac PJWS, ₹2 lac is special tags → normal slab on ₹8 lac, special rate on ₹2 lac. If the list is unchanged it carries over from last month automatically; upload a new CSV to replace it.
                </p></details>
              </Section>
            </> :
          null}
        </div>
        {isAdmin && editing && <div className="tgx-savebar">
            <span className="tgx-savebar__state">{serverChanged ? 'Configuration changed · load latest before saving' : dirty ? 'Unsaved incentive changes' : 'Reviewing saved configuration'}</span>
            <Button label="Cancel" variant="secondary" size="sm" onClick={() => requestLeave(discard)} disabled={busy} />
            <Button label="Save incentive" type="submit" size="sm" disabled={busy || serverChanged || operation === 'save'} />
          </div>}
      </form>
      <ConfirmDialog open={Boolean(confirm)} title={confirm?.title} message={confirm?.message} confirmLabel={confirm?.label}
      cancelLabel={confirm?.cancelLabel || 'Keep editing'} tone={confirm?.tone} fallbackFocusRef={editingRef}
      onCancel={() => {const current = confirm;setConfirm(null);current?.onCancel?.();}}
      onConfirm={() => {const action = confirm?.action;setConfirm(null);action?.();}} />
      <ConfirmWithReasonDialog {...reasonPrompt.dialogProps} busy={busy} />
      {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
        changed this month's figures and when, from audit.entity_change_events.
        Same admin scope as this screen (TARGET_SET_ROLES); the panel checks that
        again itself and shows nothing while the month has no saved record. */}
      <EntityHistoryPanel entityType="incentive_config" entityId={scheme?.id} recordLabel="this month’s incentive scheme" />
    </Surface>);

}
