import { Section, PageHeader, Surface } from "../../anvatrix/Chrome.jsx";
import { Pager, RecordList, Stat } from "../../anvatrix/Data.jsx";
import { SearchField } from "../../anvatrix/Fields.jsx";
import { useMedia } from '../../anvatrix/theme.js';
import { phoneLabel } from '../../components/shared/PhoneLabel.jsx';
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../../anvatrix/Button.jsx';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
  DisclosureButton,
  ResponsiveGrid } from
'../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { IconChevR, IconChevD, IconRupee, IconUsers, IconCoins, IconAward, IconChartBars, IconStore } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
  TargetLoadFailure, TargetLoadingState, istDateTime, istTime, notRsoRoleLabel, payoutBillList, payoutBillRule, payoutBillSummary, payoutBreakdownGap,
  payoutCarryAmount, payoutCarryWindowText, payoutHeadNotes, payoutKittyCarries, payoutPartRs, payoutPlanNote, payoutReportCsv, payoutShareHeads,
  payoutShowroomRows, payoutUndoFinalizeText, reasonRefusal, TARGET_REASON_MAX } from
'./targetEditorModel.js';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { payoutRowFace } from './payoutRowFace.js';
/* The row's words the page shares with "Download Excel" (owner 22-Oct-2026):
   the gate notes, the window labels, a head's line, a cycle's line and the
   scoring words live in payoutWorkbook.js, so the screen and the file are
   worded by the same code and cannot drift. */
import {
  PAYOUT_STALE_NOTE, PAYOUT_WHAT_IF_NOTE, payoutCombinedText, payoutGateIfMetLine, payoutGateLine, payoutGateInfo, payoutGateScenarioText,
  payoutHeadSubText, payoutLadderView, payoutPeriodText, payoutReconcileNote, payoutScoreLadderText, payoutScoreTierText,
  payoutScoringUnavailableText, payoutShowroomCodes, payoutShowroomsWorkedText, payoutWindowLabel, payoutWorkbookSheets, scoreNumber,
  scorePct, scoringMetricDetail, scoringParamLabel, scoringState } from
'./payoutWorkbook.js';



const currentMonth = () =>
new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

/** A known, finite amount. A missing figure is never shown as ₹0 — a real
 *  zero payout and "we do not have this number" are different facts. */
const known = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const rs = (n) => known(n) ? `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '—';

/* Tabs — RSO uses the saved/finalized snapshot engine; the three non-RSO
   classes are store-level live computes (see Set Staff Incentive). */
const TABS = [
{ v: 'rso', label: 'RSO', unit: 'RSO' },
{ v: 'store_manager', label: 'Showroom Manager', unit: 'manager' },
{ v: 'floor_manager', label: 'Floor Manager', unit: 'floor mgr' },
{ v: 'other_staff', label: 'Other Staff', unit: 'staff' }];

/* The snapshot note's last sentence for a Super admin (owner 16-Oct-2026), after the admin's. */
const UNDO_HINT = ' “Undo finalize” removes this snapshot, so the month is worked out live again for everyone until it is finalized again.';


/* Incentive-head tones — theme tokens, never literal colours, and every bar
   is paired with its head's text label. Owner 9-Oct-2026: the names used
   until now (--color-info and five more) are defined nowhere, so every bar
   was drawn with no fill. Each token below is set in every theme block of
   anvatrix/design/tokens.css (the :root fallback, light, dark and ai). Every
   head has a tone of its own, and a head on both lists keeps it; Sale takes
   --ink because the six other tones are all in use on the RSO list.
   "Kitty on bill" (owner 9-Oct-2026) is on a row only in a month whose rule
   is switched on, so an older month shows no bar, split line or head card
   for it; its CSV column reads 0 there, like any head a person has no line
   for. */
const HEAD_DEFS_RSO = [
{ key: 'diamond', label: 'Diamond', tone: 'var(--brand)' },
{ key: 'antique', label: 'Antique / PJWS', tone: 'var(--accent)' },
{ key: 'kitty', label: 'Kitty', tone: 'var(--warning)' },
{ key: 'kitty_bill', label: 'Kitty on bill', tone: 'var(--ink-muted)' },
{ key: 'collection', label: 'Collection', tone: 'var(--success)' },
{ key: 'special_other', label: 'Special (other)', tone: 'var(--danger)' }];

const HEAD_DEFS_STAFF = [
{ key: 'sale', label: 'Sale', tone: 'var(--ink)' },
{ key: 'diamond', label: 'Diamond', tone: 'var(--brand)' },
{ key: 'antique', label: 'Antique / PJWS', tone: 'var(--accent)' },
{ key: 'kitty', label: 'Kitty', tone: 'var(--warning)' }];


/* An RSO who sold in two or more showrooms this month (the engine sends
   row.showrooms only then): which showrooms and when, and that their
   figures are added up on the emp code (payoutShowroomsWorkedText, the
   Excel's Details sheet says the same). */
const ShowroomsWorked = ({ row }) => {
  const worked = payoutShowroomsWorkedText(row);
  if (!worked) return null;
  return (
    <div className="tva-mini" role="note">
            <div className="tva-mini__top">
                <span className="tva-mini__label">
                    <span className="tva-mini__head-name">{worked.title}</span>
                </span>
            </div>
            <div className="tva-mini__sub">{worked.text}</div>
        </div>);
};

/* "Kitty on bill" (owner 9-Oct-2026): a flat amount for each qualifying sale
   bill, shared equally between the RSOs who sold on the bill. An RSO's part
   can carry paise (₹25 between two is ₹12.50 each), so this card prints what
   the RSO earned to the paisa (payoutPartRs); in the whole rupees every
   other head is shown in, each half of that bill would read ₹13. The bills
   are listed on demand, in the periods block's own rows, and the rows are
   built only while the list is open: one RSO can carry 100 bills and every
   payout row on the page stays mounted.
   Which bill qualifies is the month's rule. The head says which method paid
   it, and the summary line and each bill row are worded from the head
   (payoutBillSummary, payoutBillList), so a figure is never read against
   the wrong method or the wrong price.
   Owner 10-Oct-2026, midday: on the new method a bill qualifies when its
   invoice amount is the month's set number of times the SLS amount paid on
   it, or more, both from the Payment-Wise Collection data (head method
   'sls_upsell'; each bill carries its invoice amount, the SLS amount and how
   many times).
   Owner 10-Oct-2026, afternoon: the same rule is now saved in the owner's
   own formula, "(Invoice_Amt − SLS) ÷ Invoice_Amt ≥ 50%". Such a month's
   head carries the month's "Min upsell %" beside the same method
   (min_upsell_pct) and each bill its upsell % where the times were, and the
   card reads "an upsell of 50% or more" and "(upsell 52.9%)". A month saved
   as a number of times keeps the midday words until a Super admin saves the
   rule again. A bill is one showroom + bill number (owner: "chk me bhi bill
   number 6085 hoga to dlk me bhi"), so a listed bill is named by both and
   its row key holds both.
   A month whose rule was saved before midday is still paid on the old method,
   until a Super admin saves the rule again: Kitty (SLS + Draw discount) at
   the month's set share or more of the bill's value. Its head has no method
   and reads exactly as it did; it names the value the share is measured
   against only when that is the bill's MRP with tax (base 'mrp_with_tax',
   owner 10-Oct-2026 morning; no key on the final sale price). */
const KittyBillLine = ({ label, h, rowOpen }) => {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const listed = Array.isArray(h.list) && h.list.length > 0;
  const bills = open && listed ? payoutBillList(h, rs) : null;
  return (
    <div className="tva-mini">
            <div className="tva-mini__top">
                <span className="tva-mini__label">
                    <span className="tva-mini__head-name">{label}</span>
                </span>
                <span className="tva-mini__amount ax-list-meta">{payoutPartRs(h.total)}</span>
            </div>
            <div className="tva-mini__sub">{payoutBillSummary(h)}</div>
            {listed &&
      <DisclosureButton className="tva-mini__prow" expanded={open} controls={open ? listId : undefined}
      /* Out of the Tab order while its payout row is closed: the row's
         region stays in the document, only clipped from view. */
      tabIndex={rowOpen === false ? -1 : undefined} onClick={() => setOpen((value) => !value)}>
                    <span className="tva-mini__pmid">Bill-wise list</span>
                    <span className="tva-rso-chev">{open ? <IconChevD size={15} /> : <IconChevR size={15} />}</span>
                </DisclosureButton>
      }
            {bills &&
      <div id={listId} className="tva-mini__periods">
                    {bills.rows.map((bill) =>
        <div className="tva-mini__prow" key={bill.key}>
                            {/* The bill's name sits on its own line above its detail, not
                                beside it as a period label does: it is about twice as wide,
                                and side by side on a 360–390px phone the wrapping row would
                                leave the detail a narrow column or the amount a line to itself.
                                Stacked, the amount stays at the right at every width. */}
                            <span className="tva-mini__pmid">
                                <span className="tva-mini__pwin" style={{ display: 'block' }}>{bill.id}</span>
                                {' '}{bill.detail}
                            </span>
                            <span className="ax-list-meta">{bill.amount}</span>
                        </div>
        )}
                    {bills.more > 0 && <div className="tva-mini__note">{`+ ${bills.more} more bill${bills.more === 1 ? '' : 's'}`}</div>}
                </div>
      }
        </div>);

};

/* One head's payout line inside the expanded panel. Kitty in period mode
   (kitty_periods_count ≥ 2) additionally lists each window's own line.
   Reading rule shown to users: ach% GROSS (actual) par, paisa NET par.
   Owner 9-Oct-2026: a month can pick the Diamond / Antique slab by the
   showroom's share of its total sale. Such a head (basis 'showroom_share')
   has no target or achievement % of its own, so its line reads from the
   share; a head without that key, which is every other head and every
   snapshot finalized earlier, takes the lines below exactly as before.
   Owner 16-Oct-2026: a Kitty head of a month on "Carry to next cycle, cut
   on last" (negative_basis 'carry_next_period') reads each window in the
   owner's column words in full rupees (payoutCarryWindowText). Its pay is
   worked cycle by cycle on each Final Value, so the month's net is not
   "paid on this" when it has windows. Only the last cycle's negative Final
   Value is cut (owner 16-Oct-2026, 09:05: "last wale me to cut krna he
   hame"): that window reads "→ cut −₹900 @10% (last cycle)" with −₹900 as
   its amount, and the head names its cut as every other head does ("pay ₹X
   − cut ₹Y"). A carry head that lists its cycles writes its own amount the
   way their amounts are written, so the owner's −9,000 example reads −₹900
   at the head over the cut cycle's −₹900, never ₹-900 over −₹900 (a total
   of ₹0 or more prints exactly as before); a one-cycle carry head lists no
   cycles and prints as a Fixed % head does. A carry head with no cut (every
   snapshot finalized before the cut, or a Deduct % of 0) names none,
   exactly as before. A cycle that
   has not started yet (not_started, owner 16-Oct-2026, 09:45: "jab tak cyce
   start na ho tab tak prematur value us cycle me mt dikana") reads only
   "target ₹40,000 · starts 21 Oct" with "—" as its amount: no carried
   negative, Final Value or cut shows in it before its first day. */
const HeadLine = ({ label, h, showrooms, headKey, rowOpen, whatIf }) => {
  if (!h) return null;
  if (headKey === 'kitty_bill') return <KittyBillLine label={label} h={h} rowOpen={rowOpen} />;
  const carry = payoutKittyCarries(h);
  const paidByCycle = carry && h.periods?.length > 0;
  /* Owner 22-Oct-2026: this head's slab ladder (row.what_if, sent with live
     figures to everyone who sees the row: "Everyone, RSO too"); a head
     without one, and every row without it (a finalized snapshot, a scorecard
     not read), reads exactly as before. */
  const ladder = whatIf ? (whatIf.heads || []).find((item) => item?.head === headKey) : null;
  return (
    <div className="tva-mini">
            <div className="tva-mini__top">
                <span className="tva-mini__label">
                    <span className="tva-mini__head-name">{label}</span>
                    {h.slab_down ? <span className="ax-list-meta tva-mini__slab">−{h.slab_down} slab</span> : null}
                    {h.slab_up ? <span className="ax-list-meta tva-mini__slab">+{h.slab_up} slab</span> : null}
                </span>
                <span className="tva-mini__amount ax-list-meta">{paidByCycle ? payoutCarryAmount({ total: h.total }, rs) : rs(h.total)}</span>
            </div>
            {/* A share head reads in full rupees, not the compact ₹ L / ₹ Cr of the
                other lines: the share decides the slab, so the two figures behind
                it must divide to it (payoutHeadSubText). */}
            <div className="tva-mini__sub">{payoutHeadSubText(h, label, showrooms)}</div>
            {h.gates?.length > 0 &&
      <div className="tva-mini__gates">
                    {h.gates.map((g, i) => {
          const gi = payoutGateInfo(g, showrooms);
          /* "Agar store 80% kar leta" (owner 22-Oct-2026): what this head
             would pay on today's figures were the condition met. */
          const ifMet = whatIf ? payoutGateIfMetLine(g, headKey, h, whatIf) : null;
          return (
            <Fragment key={i}>
                                <span className="ax-list-meta" style={{ color: gi.dir === 'up' ? 'var(--success)' : 'var(--warning)' }}>
                                    {payoutGateLine(g, showrooms)}
                                </span>
                                {ifMet && <span className="ax-list-meta tva-mini__ifmet">{ifMet}</span>}
                            </Fragment>);

        })}
                </div>
      }
            {h.periods?.length > 0 &&
      <div className="tva-mini__periods">
                    {h.periods.map((p, i) => {
          if (carry) {
            return (
              <div className="tva-mini__prow tva-mini__prow--carry" key={p.no}>
                                    <span className="tva-mini__pwin">P{p.no} · {payoutWindowLabel(p.from, p.to)}</span>
                                    <span className="tva-mini__pmid">{payoutCarryWindowText(p, h.periods[i + 1]?.no ?? null, rs, { keepGroups: true })}</span>
                                    <span className="ax-list-meta">{payoutCarryAmount(p, rs)}</span>
                                </div>);

          }
          return (
            <div className="tva-mini__prow" key={p.no}>
                                <span className="tva-mini__pwin">P{p.no} · {payoutWindowLabel(p.from, p.to)}</span>
                                <span className="tva-mini__pmid">{payoutPeriodText(p)}</span>
                                <span className="ax-list-meta">{rs(p.total)}</span>
                            </div>);

        })}
                </div>
      }
            {h.periods_stale && <div className="tva-mini__note">{PAYOUT_STALE_NOTE}</div>}
            {h.reconcile && <div className="tva-mini__note tva-mini__note--warn">{payoutReconcileNote(h.reconcile)}</div>}
            {ladder && <SlabLadder label={label} ladder={ladder} rowOpen={rowOpen} />}
        </div>);

};

/* "Slab ladder" (owner 22-Oct-2026: "agar 5 pr ye mil rha h to 10 pr kitna
   milta, 11 pr kitna", and at 11:05 "all the slabs there are, all the
   conditions there are"): every slab of this head, as many as the month's
   plan has, and on the value the head is paid on today:
     · At this rate — the slab's own rate on that value;
     · If reached — what the head and the whole (scored) incentive come to
       had the measure reached this slab, with today's conditions (a slab
       down shows here: "pays ₹1,358 at Slab 2 (0.25%)");
     · If reached, all conditions met — the same with every condition in the
       person's favour; only on a head where that differs somewhere;
     · Today — "paid today", "reached (−1 slab)", and while the month (a
       Kitty cycle) runs, what must be added to reach each higher slab and
       what it then pays, every condition applied.
   A Kitty month with cycles has one table per cycle, titled with the cycle
   and its value today. Worked out on the server; this only words it
   (payoutLadderView). It opens like "Bill-wise list": built only while
   open, out of the Tab order while its payout row is closed. On a phone each
   slab stacks into a small block (targets-bridge.css). */
const LadderFigure = ({ label, words }) =>
<td className="is-num tva-ladder__fig" data-label={label}>
        <span className="tva-ladder__lines">
            <span className="tva-ladder__line">{words.pays}</span>
            {words.total ? <span className="tva-ladder__line">{words.total}</span> : null}
        </span>
    </td>;

/* The columns get set widths (targets-bridge.css, table-layout: fixed), so a
   Kitty month's cycle tables, stacked one under another, split the width the
   same way: P3's long "add ₹…" words no longer push its columns out of line
   with P1's and P2's (owner's alignment rule). `hasMet` is the ladder's, the
   same for every cycle, so every table has the same columns. */
const LadderTable = ({ label, block, hasMet }) =>
<table className="tva-ladder__table">
        <caption className={block.title ? 'tva-ladder__caption' : 'sr-only'}>{block.title || `${label} slab ladder`}</caption>
        <colgroup>
            <col className="tva-ladder__col--slab" />
            <col className="tva-ladder__col--needs" />
            <col className="tva-ladder__col--rate" />
            <col className="tva-ladder__col--fig" />
            <col className="tva-ladder__col--if" />
            {hasMet && <col className="tva-ladder__col--if" />}
            <col className="tva-ladder__col--today" />
        </colgroup>
        <thead>
            <tr>
                <th scope="col">Slab</th>
                <th scope="col">Needs</th>
                <th scope="col">Rate</th>
                <th scope="col" className="is-num">At this rate</th>
                <th scope="col" className="is-num">If reached</th>
                {hasMet && <th scope="col" className="is-num">If reached, all conditions met</th>}
                <th scope="col">Today</th>
            </tr>
        </thead>
        <tbody>
            {block.rows.map((row) =>
    <tr key={row.key} className={[row.paid ? 'is-paid' : '', row.reached ? 'is-reached' : ''].filter(Boolean).join(' ') || undefined}>
                    <th scope="row" className="tva-ladder__slab">{row.slab}</th>
                    <td className="tva-ladder__needs">{row.needs}</td>
                    <td className="tva-ladder__rate">{row.rate}</td>
                    <td className="is-num tva-ladder__fig" data-label="At this rate">
                        <span className="tva-ladder__lines"><span className="tva-ladder__line">{row.onValue}</span></span>
                    </td>
                    <LadderFigure label="If reached" words={row.ifReached} />
                    {hasMet && <LadderFigure label="If reached, all conditions met" words={row.ifReachedAllMet} />}
                    <td className="tva-ladder__today">{row.status ? <span className="tva-ladder__state">{row.status}</span> : null}{row.reach ? <span className="tva-ladder__reach">{row.reach}</span> : null}</td>
                </tr>
    )}
        </tbody>
    </table>;

const SlabLadder = ({ label, ladder, rowOpen }) => {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const view = open ? payoutLadderView(ladder, label) : null;
  return (
    <>
            <DisclosureButton className="tva-mini__prow tva-ladder__toggle" expanded={open} controls={open ? regionId : undefined}
      /* Out of the Tab order while its payout row is closed: the row's
         region stays in the document, only clipped from view. */
      tabIndex={rowOpen === false ? -1 : undefined} onClick={() => setOpen((value) => !value)}>
                <span className="tva-mini__pmid">Slab ladder</span>
                <span className="tva-rso-chev">{open ? <IconChevD size={15} /> : <IconChevR size={15} />}</span>
            </DisclosureButton>
            {view &&
      <div id={regionId} className="tva-mini__periods tva-ladder">
                    <p className="tva-ladder__value">{view.valueText}</p>
                    {view.blocks.map((block) => <LadderTable key={block.key} label={label} block={block} hasMet={view.hasMet} />)}
                    <div className="tva-mini__note">{PAYOUT_WHAT_IF_NOTE}</div>
                </div>
      }
        </>);

};

/* One line of the "If conditions met" card: the condition (or the
   person-level combination), what changes on each head, and the incentive
   then. A gain is said in words ("+₹3,141"); the colour only rides on top. */
const IfMetItem = ({ text, gain }) =>
<div className="tva-ifmet__item">
        <div className="tva-ifmet__what">{text.what}</div>
        <div className="tva-mini__sub">{text.effect}</div>
        <div className="ax-list-meta tva-ifmet__result" style={Number(gain) > 0 ? { color: 'var(--success)' } : undefined}>{text.result}</div>
    </div>;

/* "If conditions met" (owner 22-Oct-2026: "agar store 80% kr leta to is
   value pr kitna earn hota"; 11:05: every condition, everything fulfilled,
   scoring too): every condition that works against this person today, and
   every up-condition not met, each on its own, with what each head and the
   whole incentive would come to on today's figures were it met; then the
   person-level figures ("If every condition were met", "Top slab on every
   head, every condition met", and at the best scoring tier when scored);
   then the incentive at each scoring payout tier. Worked out on the server,
   as many lines as it sends; a row without row.what_if, or with nothing to
   say, shows no card. */
const IfConditionsMet = ({ row, headDefs }) => {
  const whatIf = row.what_if;
  if (!whatIf) return null;
  const scenarios = Array.isArray(whatIf.gates) ? whatIf.gates.filter(Boolean) : [];
  const combined = Array.isArray(whatIf.combined) ? whatIf.combined.filter(Boolean) : [];
  const score = whatIf.score || null;
  if (!scenarios.length && !combined.length && !score) return null;
  const headLabels = Object.fromEntries(headDefs.map((head) => [head.key, head.label]));
  const words = { headLabels, heads: whatIf.heads };
  return (
    <div className="tva-mini tva-ifmet" role="group" aria-label={`If conditions met for ${row.name || row.emp_code || 'this person'}`}>
            <div className="tva-mini__top">
                <span className="tva-mini__label">
                    <span className="tva-mini__head-name">If conditions met</span>
                </span>
            </div>
            {scenarios.map((scenario, index) =>
      <IfMetItem key={`gate:${scenario.metric}:${scenario.category ?? ''}:${scenario.threshold_pct}:${index}`}
      text={payoutGateScenarioText(scenario, words)} gain={scenario.gain} />
      )}
            {combined.map((entry, index) =>
      <IfMetItem key={`all:${entry.key}:${index}`} text={payoutCombinedText(entry, words)} gain={entry.gain} />
      )}
            {score &&
      <div className="tva-ifmet__item">
                    <div className="tva-ifmet__what">{payoutScoreLadderText(score)}</div>
                    <div className="tva-mini__periods tva-ifmet__tiers">
                        {(score.tiers || []).map((tier, index) => {
            const text = payoutScoreTierText(tier);
            return (
              <div className={`tva-mini__prow${tier.now ? ' is-now' : ''}`} key={index}>
                                    <span className="tva-mini__pmid">{text.needs} · payout {text.rate}{text.now ? ' · today' : ''}</span>
                                    <span className="ax-list-meta">{text.total}</span>
                                </div>);

          })}
                    </div>
                </div>
      }
            <div className="tva-mini__note">{PAYOUT_WHAT_IF_NOTE}</div>
        </div>);

};

/* The scoring words (scoreNumber, scorePct, scoringMetricDetail,
   scoringState, scoringParamLabel) live in payoutWorkbook.js, which the
   Excel's Details sheet words its scoring lines from too. */
const ScoreMetric = ({ param }) => {
  const calculated = scoringMetricDetail(param);
  /* An admin typed this number (owner 1-Oct-2026); what it replaced stays on screen. */
  const detail = param.manual_score ?
  { display: `Manual number · calculated ${scoreNumber(param.auto_score)}`,
    title: `Set by an admin. The calculated number was ${scoreNumber(param.auto_score)} (${calculated.title}).` } :
  calculated;
  const state = scoringState(param.ach_pct);
  const rawAchievement = Number(param.ach_pct);
  const progress = Number.isFinite(rawAchievement) ?
  Math.min(100, Math.max(0, rawAchievement)) :
  0;

  /* A showroom-level parameter the engine read over two or more showrooms
     (an RSO who moved mid-month) names them. */
  const label = scoringParamLabel(param);

  return (
    <div className={`tgx-score-metric ${state.className}`}>
            <strong title={label}>{label}</strong>
            <span className="tgx-score-metric__detail" title={detail.title}>{detail.display}</span>
            <span
        className="tgx-score-progress"
        role="progressbar"
        aria-label={`${param.label} target achievement`}
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={progress}
        aria-valuetext={param.ach_pct == null ? 'Not scored' : `${scorePct(param.ach_pct, true)} of target`}>
        
                <span style={{ '--score-progress': `${progress}%` }} />
            </span>
        </div>);

};

const ScoreAchievement = ({ param }) => {
  const state = scoringState(param.ach_pct);
  const color = state.className === 'is-good' ? 'var(--success)'
    : state.className === 'is-bad' ? 'var(--danger)'
    : undefined;
  return (
    <div className={`tgx-score-achievement ${state.className}`}>
            <strong>{scorePct(param.ach_pct)}</strong>
            <span className="ax-list-meta" style={color ? { color } : undefined}>{state.label}</span>
        </div>);

};

const SCORE_COLUMNS = [
{
  key: 'metric',
  header: 'Metric',
  render: (param) => <ScoreMetric param={param} />
},
{
  key: 'achievement',
  header: 'Achievement',
  align: 'right',
  render: (param) => <ScoreAchievement param={param} />
},
{
  key: 'weightage',
  header: 'Weight',
  align: 'right',
  render: (param) => scoreNumber(param.weightage)
},
{
  key: 'score',
  header: 'Score',
  align: 'right',
  render: (param) => <strong className="tgx-score-points">{scoreNumber(param.score)}</strong>
}];


const scoringMobileCard = (param) => {
  const detail = scoringMetricDetail(param);
  return {
    title: param.label,
    meta: <ScoreAchievement param={param} />,
    fields: [
    { key: 'actual-target', label: 'ACTUAL / TARGET', value: <span title={detail.title}>{detail.display}</span> },
    { key: 'weightage', label: 'WEIGHT', value: scoreNumber(param.weightage) },
    { key: 'score', label: 'SCORE', value: <strong>{scoreNumber(param.score)}</strong> }]

  };
};

const ScoreGroup = ({ title, params }) => {
  if (!params.length) return null;
  /* RecordList migration must keep the same figures the old AppDataTable
     showed on every row: Actual · Target (ScoreMetric), achievement, weight,
     and score. Burying Actual/Target only inside nested facts left the
     payload's param.actual / target blank on the face of the card. */
  const items = params.map((param) => {
    const card = scoringMobileCard(param);
    return {
      id: String(param.param_key),
      title: <ScoreMetric param={param} />,
      meta: card.meta,
      figure: (
        <>
          <span className="ax-list-meta" title="Weight">{SCORE_COLUMNS[2].render(param)}</span>
          {SCORE_COLUMNS[3].render(param)}
        </>
      ),
      facts: card.fields.map((field) => ({ k: field.label, v: field.value })),
    };
  });
  return (
    <section className="tgx-score-group" aria-label={title}>
            <header className="tgx-score-group__head">
                <h4>{title}</h4>
                <span>{params.length} parameter{params.length === 1 ? '' : 's'}</span>
            </header>
            <RecordList items={items} empty="No scoring parameters" />
        </section>);

};

const ScoringBreakdown = ({ row }) => {
  const params = row.scoring?.params || [];
  const percentageParams = params.filter((param) => Number(param.section) === 1);
  const valueParams = params.filter((param) => Number(param.section) === 2);
  /* Owner 1-Oct-2026: a negative incentive is recovered in full, so the
     payout rate was not applied (the engine says so). A snapshot finalized
     before that rule carries no flag and was scaled, so it reads as before. */
  const rateApplied = row.scoring.payout_rate_applied !== false;

  return (
    <section className="tgx-score-block" aria-label={`Scoring breakdown for ${row.name || row.emp_code || 'record'}`}>
            <div className="tgx-score-summary">
                <div className="tgx-score-summary__intro">
                    <span>SCORING RESULT</span>
                    <strong>{scorePct(row.scoring.total_score_pct, true)}</strong>
                    <small>Weighted score across {params.length} active parameters</small>
                </div>
                <div className="tgx-score-summary__metric">
                    <span>PAYOUT RATE</span>
                    <strong>{scorePct(row.scoring.payout_pct, true)}</strong>
                    <small>{rateApplied ? 'Applied to base incentive' : 'Not applied to a negative incentive'}</small>
                </div>
                <div className="tgx-score-summary__metric">
                    <span>FINAL INCENTIVE</span>
                    <strong>{rs(row.total)}</strong>
                    <small>
                        {row.base_incentive == null ?
            'Scored monthly payout' :
            rateApplied ?
            `${rs(row.base_incentive)} × ${scorePct(row.scoring.payout_pct, true)}` :
            `${rs(row.base_incentive)} kept in full`}
                    </small>
                </div>
            </div>

            <ResponsiveGrid mobile={1} tablet={1} desktop={1} className="tgx-score-groups">
                <ScoreGroup title="Rate-Based Metrics" params={percentageParams} />
                <ScoreGroup title="Count-Based Metrics" params={valueParams} />
            </ResponsiveGrid>
        </section>);

};

/* Two different facts, never merged: the scorecard returned no active
   parameters (normal for a month with no scorecard — payout stays 100%), or
   the scorecard could not be READ at all, in which case there is no payable
   figure for this person and the pre-scoring ₹ must not be mistaken for one. */
const ScoringUnavailable = ({ row }) => {
  const words = payoutScoringUnavailableText(row);
  return (
    <div className="tgx-score-empty" role="status">
            <strong>{words.title}</strong>
            <span>{words.text}</span>
        </div>);
};


/* Scoring layer already on the row: base_incentive is the pre-scoring ₹
   (shown as Actual), total is the scored payable (Final). Never invent a
   figure — missing sides use the product words Not scored / No data. When
   the scorecard could not be read, every amount reads "—" and the row says
   the payout is on hold (PAY-01, owner 25-Sep-2026): payoutRowFace.js. */
const PayRow = ({ row, open, onToggle, headDefs }) => {
  const panelId = `payout-${String(row.rso_key || row.emp_code || 'row').replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const face = payoutRowFace(row);

  return (
    <div className={`tva-rso-card ${open ? 'is-open' : ''}`}>
            <DisclosureButton
        className="tva-perf-head tva-perf-head--rso"
        onClick={onToggle}
        expanded={open}
        /* Named only while the region is in the document (see below): a
           dangling aria-controls is an error, not a hint. */
        controls={open ? panelId : undefined}>
        
                <span className="tva-perf-id ax-list-meta">{row.emp_code || '—'}</span>
                <span className="tva-perf-name">
                    <span className="tva-rso-name__text">{row.name}</span>
                    {/* The note wraps rather than ellipsis-clip (.ax-list-meta is nowrap):
                        a phone must still read "payout on hold". */}
                    {face.note ? <span className="ax-list-meta tva-perf-hold" style={{ display: 'block', whiteSpace: 'normal' }}>{face.note}</span> : null}
                </span>
                <span className="tva-perf-showroom">
                    <span className="tva-perf-showroom__label">Showroom</span>
                    <span className="tva-perf-branch">{row.branch_code || '—'}</span>
                </span>
                <span className="tva-perf-score tva-perf-score--actual">
                    <span className="tva-perf-score__label">Actual</span>
                    <span className="ax-list-meta">{face.actual}</span>
                </span>
                <span className="tva-perf-score tva-perf-score--final">
                    <span className="tva-perf-score__label">Final</span>
                    <span className="ax-list-meta">{face.final}</span>
                </span>
                {/* The visual column caption is decorative (aria-hidden), so the
          amount carries its own name here instead of being read as a
          bare number. */}
                <span className="tva-perf-metric">
                    <span className="sr-only">Incentive</span>
                    <span className="ax-list-meta">{face.incentive}</span>
                </span>
                <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
            </DisclosureButton>
            <div id={panelId} role="region" aria-label={`Payout details for ${row.name || row.emp_code || 'record'}`} className={`ax-expand tva-rso-body${open ? ' is-open' : ''}`}>
                        <div className="ax-expand-clip">
<ShowroomsWorked row={row} />
<div className="tva-perf-grid">
                            {headDefs.map((hd) => <HeadLine key={hd.key} headKey={hd.key} label={hd.label} h={row.heads?.[hd.key]} showrooms={row.showrooms} rowOpen={open} whatIf={row.what_if} />)}
                        </div>
<IfConditionsMet row={row} headDefs={headDefs} />
                        {row.scoring?.params?.length > 0 ?
          <ScoringBreakdown row={row} /> :
          <ScoringUnavailable row={row} />}
                    </div>
            </div>
        </div>);

};

/* Share of a total, 0.1% steps. The bar width is clamped to 0–100%: a ₹0 or
   below-zero line (a kitty negative cut) draws an empty bar, never a full one. */
const shareOf = (value, total) => total > 0 && Number.isFinite(Number(value)) ? Math.round(Number(value) / total * 1000) / 10 : 0;
const barWidth = (pct) => `${Math.min(100, Math.max(0, pct))}%`;

/* The rupee format of one head's bar. Owner 9-Oct-2026: a "Kitty on bill"
   amount is shared equally between the RSOs who sold on the bill, so that
   head's figure can carry paise, and its card prints them (KittyBillLine).
   In whole rupees the bars showed the same figure as ₹13 beside the card's
   ₹12.50: one amount, two ways, on one page. So this head keeps its paise in
   "Incentive by head" and in a showroom's split too. Every other head stays
   in whole rupees, as do a person's, a showroom's and the grand total. */
const headRs = (key) => key === 'kitty_bill' ? payoutPartRs : rs;

/* One breakdown line — label · share-bar · ₹ · % of total · optional meta.
   `format` prints the ₹ (headRs); the page's whole rupees when none is given. */
const BreakdownBar = ({ label, value, total, tone, meta, format = rs }) => {
  const pct = shareOf(value, total);
  return (
    <div className="tgx-bd-row">
            <span className="tgx-bd-label">{label}</span>
            <span className="tgx-bd-track" aria-hidden>
                <span className="tgx-bd-fill" style={{ width: barWidth(pct), background: tone }} />
            </span>
            <span className="tgx-bd-val tgx-ach">{format(value)}</span>
            <span className="tgx-bd-pct">{pct}%</span>
            {meta != null && <span className="tgx-bd-meta">{meta}</span>}
        </div>);

};

/* The small line under a showroom bar: who is on the payout there, and why a
   ₹0 bar is ₹0 (nobody on the payout, or nobody earned). A showroom off the
   viewer's roster is only known to be closed when the roster is every active
   showroom (admins). For anyone else it may also be an active showroom outside
   their own: a live RSO row carries the showroom the RSO mostly sold at, which
   need not be the one they are assigned to. */
const showroomMeta = (s, unit, allShowrooms) => {
  const parts = [];
  if (s.unassigned) parts.push(`${s.rsos} ${unit}${s.rsos === 1 ? '' : 's'} with no showroom on record`);else
  if (s.rsos === 0) parts.push(`no ${unit}s on this payout`);else
  parts.push(`${s.paid}/${s.rsos} ${unit} paid`);
  if (s.missing > 0) parts.push(`${s.missing} without a figure`);
  if (s.onRoster === false) {
    /* Short enough to stay on the one-line meta at 360px. */
    parts.push(allShowrooms ? 'not on the active showroom list' : 'closed, or not one of your showrooms');
  }
  return parts.join(' · ');
};

/* One showroom row — collapsed = share bar of grand total; expanded = head split. */
const ShowroomBar = ({ s, grand, open, onToggle, headDefs, unit, allShowrooms }) => {
  const pct = shareOf(s.total, grand);
  const heads = headDefs.
  map((h) => ({ ...h, value: s.heads?.[h.key] || 0 })).
  filter((h) => h.value > 0).
  sort((a, b) => b.value - a.value);
  /* The region this head opens (CLEANUP-R3-G2-FU5). */
  const shroomPanelId = `tgx-shroom-${String(s.code || 'row').replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  return (
    <div className={`tgx-shroom ${open ? 'is-open' : ''}`}>
            <DisclosureButton className="tgx-shroom__head" onClick={onToggle} expanded={open}
      controls={open ? shroomPanelId : undefined}>
                <span className="tgx-bd-label">{s.code}</span>
                <span className="tgx-bd-track" aria-hidden>
                    <span className="tgx-bd-fill" style={{ width: barWidth(pct) }} />
                </span>
                <span className="tgx-bd-val tgx-ach">{rs(s.total)}</span>
                <span className="tgx-bd-pct">{pct}%</span>
                <span className="tgx-shroom__chev">{open ? <IconChevD size={15} /> : <IconChevR size={15} />}</span>
                <span className="tgx-bd-meta">{showroomMeta(s, unit, allShowrooms)}</span>
            </DisclosureButton>
            <div id={shroomPanelId} className={`ax-expand tgx-shroom__body${open ? ' is-open' : ''}`}>
                        <div className="ax-expand-clip">
<div className="tgx-shroom__heads">
                            {heads.length ?
            heads.map((h) =>
            <BreakdownBar key={h.key} label={h.label} value={h.value} total={s.total} tone={h.tone} format={headRs(h.key)} />
            ) :
            <div className="tva-empty">{s.rsos === 0 ? `No ${unit}s on this payout for this showroom.` : 'No incentive earned under any head here.'}</div>}
                        </div>
                    </div>
            </div>
        </div>);

};

/* Owner 9-Oct-2026: a month whose plan was never saved on Set RSO Incentive
   is still worked out, on last month's plan or on the built-in template, and
   until now it looked like any other month. The engine names that basis
   (plan_source) on a live payout, and Finalize is refused until the plan is
   saved; this is the standing notice above the list. A saved month, and a
   finalized snapshot, carry no plan_source and show nothing. */
const PlanNotSavedNote = ({ planSource }) => {
  const note = payoutPlanNote(planSource);
  if (!note) return null;
  return (
    <div className="tgx-feedback tgx-feedback--warning" role="status">
            <p>{note}</p>
        </div>);

};

export default function RsoIncentivePayout() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const month = params.get('month') || currentMonth();
  /* Two tiles to a line under 600px (targets-bridge.css), where "Total
     incentive · Sep 2026" took two lines: the month moves to the caption
     there (owner decision 25-Sep-2026: no label wraps on a phone). */
  const twoUp = useMedia('(max-width: 599px)');

  const { user } = useAuth();
  const isAdmin = ['super_admin', 'admin'].includes(user?.role);
  /* Undo finalize is a Super admin's alone (owner 16-Oct-2026); the API refuses anyone else (403). */
  const isSuperAdmin = user?.role === 'super_admin';
  /* RSO see only their own RSO incentive; staff tabs are for managers/admins.
     An Other Staff login (owner 1-Oct-2026) sees the Other Staff tab alone,
     and the server sends only its own row. */
  const showStaffTabs = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'].includes(user?.role);
  const ownTab = user?.role === 'other_staff' ? 'other_staff' : 'rso';
  const tabs = showStaffTabs ? TABS : TABS.filter((t) => t.v === ownTab);

  const [tab, setTab] = useState(ownTab);
  const tabDef = TABS.find((t) => t.v === tab) || TABS[0];
  const isRso = tab === 'rso';
  const headDefs = isRso ? HEAD_DEFS_RSO : HEAD_DEFS_STAFF;

  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [openKeys, setOpenKeys] = useState(() => new Set());
  const [openShrooms, setOpenShrooms] = useState(() => new Set());
  const [live, setLive] = useState(false); // admin: view live numbers even when finalized (RSO only)
  const [finalizing, setFinalizing] = useState(false);
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const [finalizeFailure, setFinalizeFailure] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  /* "Download Excel" (owner 22-Oct-2026) is building its file. */
  const [buildingExcel, setBuildingExcel] = useState(false);
  const excelPending = useRef(false);
  /* A (re-)finalize that moved the frozen grand total stays visible until dismissed. */
  const [totalChange, setTotalChange] = useState(null);
  const finalizePending = useRef(false);
  const finalizeRef = useRef(null);
  /* Undo finalize (owner 16-Oct-2026): its reason dialog, the run, a refused
     reason (kept on the dialog's field), and where focus goes once the month
     reads live again: the Undo button it was opened from is gone by then. */
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undoRefusal, setUndoRefusal] = useState('');
  const undoPending = useRef(false);
  const focusAfterUndo = useRef(false);
  const tabRefs = useRef({});
  const [shPage, setShPage] = useState(1);

  /* Branches → branch_id → code map for the showroom breakdown. Rarely
     changes, so cache it longer; never blocks the page. */
  const branchesQ = useApiQuery(
    ['targets', 'branches'],
    () => targetsApi.branches(),
    { staleTime: 10 * 60 * 1000 }
  );
  const branchMap = useMemo(
    () => Object.fromEntries((branchesQ.data || []).map((b) => [b.id, b.code])),
    [branchesQ.data]
  );
  const branchReady = !branchesQ.loading;

  /* Payout — cached 60s, instant on revisit. A finalized RSO snapshot is
     frozen (don't poll); live + staff tabs recompute every 10 min. */
  const payoutKey = useMemo(() => ['targets', 'incentive-payout', { month, live, tab }], [month, live, tab]);
  const payoutQ = useApiQuery(
    payoutKey,
    () => targetsApi.incentivePayout(month, live, tab),
    { refetchInterval: (query) => query.state.data?.finalized && !live ? false : 10 * 60 * 1000 }
  );
  const data = payoutQ.data;
  const loading = payoutQ.loading;
  const error = payoutQ.error;
  const load = payoutQ.refetch;
  const loadMessage = error ?
  getApiErrorMessage(queryClient.getQueryState(payoutKey)?.error, 'The incentive payout could not be computed.') :
  '';
  /* A live payout carries computed_at (when the engine ran). An older API
     without it falls back to when this copy was last fetched successfully —
     never a guess, and always IST. */
  const computedSource = data?.computed_at || payoutQ.updatedAt;
  const computedAt = istDateTime(computedSource);
  const computedTime = istTime(computedSource);
  const finalizedAt = istDateTime(data?.finalized_at);

  useEffect(() => {setPage(1);setOpenKeys(new Set());}, [q, month, tab, live]);
  useEffect(() => {setShPage(1);setOpenShrooms(new Set());}, [month, live, tab]);

  /* Runs from the ConfirmDialog. The ref blocks a second activation that
     lands before React re-renders the dialog as busy. */
  const finalize = async () => {
    if (finalizePending.current || !isAdmin) return;
    finalizePending.current = true;
    setFinalizing(true);setFinalizeFailure('');
    const label = tabDef.label;
    try {
      const r = await targetsApi.finalizeIncentive(month, tab);
      toast.success(`Finalized — ${r.count} ${tabDef.unit}${r.count === 1 ? '' : 's'} · ${rs(r.grandTotal)}`);
      setTotalChange(r.grandTotalChanged && r.previousGrandTotal != null ?
      { month, tab, label, from: r.previousGrandTotal, to: r.grandTotal } :
      null);
      setLive(false);load();
    } catch (e) {setFinalizeFailure(getApiErrorMessage(e, `Could not finalize ${label} incentive.`));} finally
    {finalizePending.current = false;setFinalizing(false);setConfirmFinalize(false);}
  };

  /* Owner 16-Oct-2026 ("galti se finaliz ho gya oct ka showroom manager ka"):
     a Super admin removes this class's snapshot of the month, so the month is
     worked out live again for everyone and "Finalize & Save" freezes it anew.
     Runs from the reason dialog; the ref blocks a second activation, as
     finalize's does. A refused reason stays on the dialog's field. Any other
     failure is shown where a Finalize failure is; when the month holds no
     snapshot any more (409 NOT_FINALIZED, undone meanwhile) the payout is read
     again, so the page shows what the server holds. A grand-total notice of an
     earlier re-finalize of this class and month is about a snapshot that is
     gone, so it goes too.
     Either way the snapshot on screen is one the server no longer holds, and
     the live figures are the slow path: a plain refetch kept "✓ Finalized",
     Re-finalize and Undo finalize live until they came back, and kept the
     snapshot for good if that read failed. So it is dropped from the cache:
     the tab reads "Computing payout", then the live month, or the load
     failure with Try again (owner 16-Oct-2026, review). */
  const dropSnapshot = () => queryClient.resetQueries({ queryKey: payoutKey, exact: true });
  const undoFinalize = async (reason) => {
    if (undoPending.current || !isSuperAdmin) return;
    undoPending.current = true;
    setUndoing(true);setUndoRefusal('');setFinalizeFailure('');
    const label = tabDef.label;
    let keepOpen = false;
    try {
      await targetsApi.unfinalizeIncentive(month, tab, reason);
      toast.success(`Finalize undone — ${label} incentive for ${prettyMonth(month)} is live again.`);
      setTotalChange((change) => change && change.month === month && change.tab === tab ? null : change);
      focusAfterUndo.current = true;
      setLive(false);dropSnapshot();
    } catch (e) {
      const refused = reasonRefusal(e);
      if (refused) {keepOpen = true;setUndoRefusal(refused);} else
      {
        setFinalizeFailure(getApiErrorMessage(e, `Could not undo the finalize of ${label} incentive.`));
        if (e?.response?.data?.code === 'NOT_FINALIZED') {focusAfterUndo.current = true;dropSnapshot();}
      }
    } finally
    {undoPending.current = false;setUndoing(false);if (!keepOpen) setConfirmUndo(false);}
  };
  /* Once the month reads live, focus goes to "Finalize & Save", the next step:
     on the class and month undone only. A switch of tab or month first (say
     after the live read failed) leaves focus where the viewer put it. */
  useEffect(() => {focusAfterUndo.current = false;}, [month, tab]);
  useEffect(() => {
    if (!focusAfterUndo.current || !data || data.finalized) return;
    focusAfterUndo.current = false;
    finalizeRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [data]);

  const toggle = (k) => setOpenKeys((s) => {const n = new Set(s);n.has(k) ? n.delete(k) : n.add(k);return n;});
  const toggleShroom = (c) => setOpenShrooms((s) => {const n = new Set(s);n.has(c) ? n.delete(c) : n.add(c);return n;});

  /* Tabs pattern: one tab stop for the whole list (roving tabIndex), arrows
     and Home/End move focus, Enter/Space activates the focused tab. */
  const selectTab = (value) => {if (tab !== value) {setTab(value);setLive(false);}};
  const onTabKeyDown = (index) => (event) => {
    const last = tabs.length - 1;
    const target = event.key === 'ArrowRight' ? index === last ? 0 : index + 1 :
    event.key === 'ArrowLeft' ? index === 0 ? last : index - 1 :
    event.key === 'Home' ? 0 :
    event.key === 'End' ? last :
    null;
    if (target === null) return;
    event.preventDefault();
    tabRefs.current[tabs[target].v]?.focus();
  };

  const rows = useMemo(() => {
    const src = data?.rows || [];
    const n = q.trim().toLowerCase();
    return n ? src.filter((r) => `${r.name || ''} ${r.emp_code || ''} ${r.branch_code || ''}`.toLowerCase().includes(n)) : src;
  }, [data, q]);
  const pageCount = rows.length > 0 ?
  Math.ceil(rows.length / PAGINATION_PAGE_SIZE) :
  0;
  const validPage = Math.min(Math.max(1, page), pageCount || 1);
  const pageRows = rows.slice(
    (validPage - 1) * PAGINATION_PAGE_SIZE,
    validPage * PAGINATION_PAGE_SIZE
  );

  /* ── Analysis (client-side from the full, unfiltered payout) ── */
  const allRows = data?.rows || [];
  /* The scorecard could not be READ, so no row has a payable figure: every
     total is null and the grand total is null. Nothing derived from them may
     be shown — a ₹0 here would read as "this showroom earned nothing", which
     is a different fact from "we do not have this number" (see `known`). */
  const scoringUnavailable = Boolean(data?.scoring_unavailable);
  /* Numeric ONLY for bar widths and share %, never for a displayed amount:
     a null grand total collapses to 0 here, so every ₹ on screen is
     formatted from data.grandTotal / the row figure through rs(). */
  const grand = Number(data?.grandTotal) || 0;

  const headTotals = useMemo(() => {
    const sum = (h) => allRows.reduce((a, r) => a + Number(r.heads?.[h]?.total || 0), 0);
    return headDefs.
    map((h) => ({ ...h, value: sum(h.key) })).
    filter((h) => h.value > 0).
    sort((a, b) => b.value - a.value);
  }, [data, headDefs]);

  /* The October-2026 options this payout uses (owner 9-Oct-2026): a slab
     picked by showroom share, and the "Kitty on bill" rule. Both are named in
     the hint under the list and in the CSV report block. A month that uses
     neither, which is every month before October 2026, gains no word. */
  const shareHeads = useMemo(() => payoutShareHeads(allRows, headDefs), [data, headDefs]);
  const billRule = useMemo(() => payoutBillRule(allRows), [data]);

  /* Owner decision OQ-16: the breakdown lists EVERY showroom in the viewer's
     roster, even at ₹0, plus one "Unassigned" row for payout rows that carry
     no showroom (an RSO saved by emp code with no user record), so it adds up
     to the grand total by construction. The roster is GET /targets/branches
     (scoped, active showrooms); a showroom that is on the payout but not on
     the roster (closed since, or outside a scoped viewer's showrooms) is
     still listed, and says so. */
  const rosterKnown = Boolean(branchesQ.data) && !branchesQ.error;
  const breakdown = useMemo(
    () => payoutShowroomRows(allRows, {
      branches: branchesQ.data || [], branchMap, headKeys: headDefs.map((head) => head.key), rosterKnown
    }),
    [data, branchesQ.data, branchMap, headDefs, rosterKnown]
  );
  const byShowroom = breakdown.showrooms;
  const unassigned = breakdown.unassigned;
  /* 0 whenever every row is placed, which is always, unless the API's grand
     total and its own rows disagree — then the card says so, with both figures. */
  const unreconciled = payoutBreakdownGap(data?.grandTotal, breakdown);
  const showroomSub = `${byShowroom.length} showroom${byShowroom.length === 1 ? '' : 's'}${unassigned ? ' + Unassigned' : ''} · ${rs(breakdown.total)} of ${rs(data?.grandTotal)} grand total`;

  const shPages = byShowroom.length > 0 ?
  Math.ceil(byShowroom.length / PAGINATION_PAGE_SIZE) :
  0;
  const shPageSafe = Math.min(Math.max(1, shPage), shPages || 1);
  const shroomRows = byShowroom.slice(
    (shPageSafe - 1) * PAGINATION_PAGE_SIZE,
    shPageSafe * PAGINATION_PAGE_SIZE
  );

  useEffect(() => {
    if (!data || payoutQ.isFetching) return;
    if (page !== validPage) setPage(validPage);
    if (shPage !== shPageSafe) setShPage(shPageSafe);
  }, [data, page, payoutQ.isFetching, shPage, shPageSafe, validPage]);

  const topEarner = allRows.length ? allRows.reduce((b, r) => r.total > (b?.total || 0) ? r : b, null) : null;

  /* What the Undo finalize dialog says: the snapshot on screen, its people and its total. */
  const undoText = payoutUndoFinalizeText({ classLabel: tabDef.label, unit: tabDef.unit, monthLabel: prettyMonth(month),
    count: allRows.length, total: data?.grandTotal, isRso }, rs);

  /* The report block of both downloads (SEC-19): the month, class, view and
     as-of time, and what the figures are. One builder (owner 22-Oct-2026), so
     the Excel's "Report info" sheet reads exactly what the CSV's block reads. */
  const reportMeta = (rowsAll) => {
    const snapshot = data?.finalized && !live;
    const scope = ['super_admin', 'admin'].includes(user?.role) ? 'All showrooms' :
    ['user', 'other_staff'].includes(user?.role) ? 'Your own payout' : 'Your assigned showrooms';
    const keptNegative = rowsAll.filter((r) => r.scoring?.payout_rate_applied === false).length;
    const manualNumbers = rowsAll.reduce((n, r) => n + (r.scoring?.params || []).filter((p) => p.manual_score).length, 0);
    const movers = rowsAll.filter((r) => r.showrooms?.length > 1);
    const planNote = isRso ? payoutPlanNote(data?.plan_source) : null;
    return {
        report: `${tabDef.label} incentive payout`,
        scope,
        filters: [['Month', prettyMonth(month)], ['Class', tabDef.label], ['View', snapshot ? 'Finalized snapshot' : 'Live estimate']],
        dateBasis: `Sales, Kitty and collection in ${prettyMonth(month)} (IST)`,
        asOf: snapshot ? finalizedAt ? `Finalized ${finalizedAt}` : 'Finalized (time not recorded)' :
        computedAt ? `Computed ${computedAt}` : 'Computed time unavailable',
        coverage: `${rowsAll.length} ${tabDef.unit}${rowsAll.length === 1 ? '' : 's'} · grand total ${rs(data?.grandTotal)}`,
        /* The file must carry the same fact the page does. Without this
           line the export of a month whose scorecard could not be read
           looks ordinary: a blank Incentive Total column (toReportCsv
           never writes 0 for a missing figure) beside per-head rupees
           that are PRE-scoring, with nothing to say why. */
        notes: [
        ...(scoringUnavailable ?
        [['Scorecard', 'Could not be read, so there is no payable figure for this month. ' +
        'The Incentive Total column is deliberately blank and the head columns are pre-scoring amounts. ' +
        'Do not pay from this file.']] :
        []),
        /* The page's notice, in the file as well (owner 9-Oct-2026): a live
           estimate of a month whose plan is not saved must not read like
           any other month's. */
        ...(planNote ? [['Incentive plan', planNote]] : []),
        ...(unassigned ? [['Unassigned', `${unassigned.rsos} ${tabDef.unit}${unassigned.rsos === 1 ? '' : 's'} with no showroom on record carr${unassigned.rsos === 1 ? 'ies' : 'y'} ${rs(unassigned.total)}`]] : []),
        ...(keptNegative ? [['Negative incentive', `${keptNegative} ${tabDef.unit}${keptNegative === 1 ? '' : 's'}: the payout % is not applied to a negative incentive, so Incentive Total equals Base Incentive.`]] : []),
        ...(manualNumbers ? [['Manual numbers', `${manualNumbers} parameter score${manualNumbers === 1 ? ' was' : 's were'} typed by an admin (Set Scoring) instead of calculated.`]] : []),
        /* What the figure in a showroom-share head's column, and in the
           Kitty on bill column, is (owner 9-Oct-2026). */
        ...payoutHeadNotes(rowsAll, headDefs),
        ...(movers.length ? [['Worked in two or more showrooms', movers.map((r) => `${r.name || r.emp_code} (${r.emp_code}): ${payoutShowroomCodes(r.showrooms)}`).join('; ') +
        ' - figures added up on the emp code; showroom checks use these showrooms together.']] : []),
        ...(isRso && data?.not_rso?.length ? [['Not counted (not an RSO)', data.not_rso.map((p) => `${p.rso_name || p.emp_code} (${p.emp_code}): ${notRsoRoleLabel(p.role)}`).join('; ') +
        ' - not an RSO when the month ended, so the saved RSO target is not counted.']] : [])]
    };
  };
  /* A month without the "Kitty on bill" rule keeps the columns its file
     always had: an extra column of 0 would read as "earned nothing" where
     there was no such rule, and would shift Collection for anyone who reads
     the file by position. The Excel's Payout sheet uses the same columns. */
  const csvHeadDefs = billRule ? headDefs : headDefs.filter((head) => head.key !== 'kitty_bill');

  /* CSV (SEC-19): the report block, then one row per person; emp and
     showroom codes are text columns. Owner 22-Oct-2026: "abhi jese download
     ho rha h wo to chahiye he chahiye" — this file stays exactly as it was. */
  const download = () => {
    const rowsAll = data?.rows || [];
    if (!rowsAll.length) return;
    const { csv, hasScoring } = payoutReportCsv({ rows: rowsAll, headDefs: csvHeadDefs, meta: reportMeta(rowsAll) });
    downloadCsv(`incentive-${tab}-${month}.csv`, csv);
    toast.success(`${rowsAll.length} ${tabDef.unit}${rowsAll.length === 1 ? '' : 's'} downloaded${hasScoring ? ' (with scoring)' : ''}.`);
  };

  /* "Download Excel" (owner 22-Oct-2026): the CSV's sheet plus each person's
     full details, every slab ladder and every "if the condition were met",
     built in the browser from the payout on screen (payoutWorkbookSheets), so
     the file always equals the screen. The writer is loaded on first use. The
     ref blocks a second activation that lands before React re-renders the
     button as busy. */
  const downloadExcel = async () => {
    const rowsAll = data?.rows || [];
    if (!rowsAll.length || excelPending.current) return;
    excelPending.current = true;
    setBuildingExcel(true);
    const name = `incentive-${tab}-${month}.xlsx`;
    try {
      const sheets = payoutWorkbookSheets({ rows: rowsAll, headDefs, csvHeadDefs, meta: reportMeta(rowsAll), tabLabel: tabDef.label,
        unit: tabDef.unit, isRso, finalized: Boolean(data?.finalized && !live), canViewLive: isAdmin });
      const { buildXlsx, downloadXlsx } = await import('../../utils/xlsxWriter.js');
      downloadXlsx(name, await buildXlsx({ sheets }));
      toast.success(`${rowsAll.length} ${tabDef.unit}${rowsAll.length === 1 ? '' : 's'} downloaded as Excel.`);
    } catch (e) {
      const reason = String(e?.message || '').trim();
      toast.error(reason ? `Could not build the Excel file: ${reason}` : 'Could not build the Excel file.');
    } finally {excelPending.current = false;setBuildingExcel(false);}
  };

  return (
    <Surface className="tgx tgx--payout" themeControl={false}>
            <PageHeader
              title="Incentive (₹)"
              subtitle="Computed ₹ incentive from the locked config + live actuals — RSO, Showroom Manager, Floor Manager & Other Staff."
            />
            <div className="tva-toolbar">
                <TargetMonthFilter month={month} max={currentMonth()}
        onChange={(value) => setParams({ month: value || currentMonth() })} />
                <div className="tgx-toolbar-status">
                    {data?.scheme && <span className="ax-list-meta" style={{ color: data.locked ? 'var(--success)' : 'var(--warning)' }}>{data.locked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                    {data?.finalized && !live && <span className="ax-list-meta" style={{ color: 'var(--success)' }}>✓ Finalized{finalizedAt ? ` · ${finalizedAt}` : ''}</span>}
                    {live && <span className="ax-list-meta" style={{ color: 'var(--warning)' }}>Live (unsaved)</span>}
                    {!isRso && !data?.finalized && !live && <span className="ax-list-meta" style={{ color: 'var(--warning)' }}>Live · config-driven</span>}
                    {data && !(data.finalized && !live) &&
          <span className="tva-resolved">{computedAt ? `Computed ${computedAt}` : 'Computed time unavailable'}</span>
          }
                </div>
                <span className="tva-toolbar__spacer" />
                {isAdmin && <span
          ref={finalizeRef}><Button label={


          data?.finalized ? 'Re-finalize' : 'Finalize & Save'} variant="primary" size="sm" onClick={() => {if (!finalizePending.current) {setFinalizeFailure('');setConfirmFinalize(true);}}} disabled={!data || Boolean(error) || Boolean(data?.scoring_unavailable) || finalizing} /></span>

        }
                {/* Secondary actions: inline from 768px, behind one button on a phone. */}
                <div className="tgx-more">
                    <Button label="More actions" variant="secondary" size="sm" className="tgx-more__toggle"

          onClick={() => setMoreOpen((open) => !open)} />

          
                    <div id="payout-more-actions" className={`tgx-more__group${moreOpen ? '' : ' is-collapsed'}`}>
                        <Button label="Refresh" variant="ghost" size="sm" onClick={load} disabled={payoutQ.isFetching} />
                        {isAdmin && data?.finalized && <Button label={
            live ? 'View saved' : 'View live'} variant="ghost" size="sm" onClick={() => setLive((v) => !v)} />
            }
                        {/* Owner 16-Oct-2026: a Super admin, on a class's finalized snapshot, may undo it. */}
                        {isSuperAdmin && data?.finalized && !live && <Button label="Undo finalize" variant="ghost" size="sm"
            onClick={() => {if (!undoPending.current) {setUndoRefusal('');setFinalizeFailure('');setConfirmUndo(true);}}}
            disabled={Boolean(error) || finalizing || undoing} />
            }
                        {isAdmin && <Button label={


            isRso ? 'Incentive config' : 'Staff config'} variant="secondary" size="sm" onClick={() => navigate(isRso ? `/targets/incentive?month=${month}` : `/targets/staff-incentive?month=${month}`)} />

            }
                        {data?.rows?.length > 0 && <Button label="Download CSV" variant="ghost" size="sm" onClick={download} />}
                        {data?.rows?.length > 0 && <Button label="Download Excel" variant="ghost" size="sm" onClick={downloadExcel} disabled={buildingExcel} />}
                    </div>
                </div>
            </div>

            {finalizeFailure && <p className="tgx-feedback" role="alert">{finalizeFailure}</p>}
            {/* The scorecard read FAILED (not "the scorecard is empty"): the
        scored payout cannot be worked out, so the page says so beside
        the grand total and Finalize is blocked — an un-scored total must
        never reach the official snapshot. */}
            {data?.scoring_unavailable &&
      <div className="tgx-feedback tgx-feedback--warning" role="alert">
                    <p>
                        The scorecard could not be read, so no {tabDef.label} incentive figure can be shown or saved
                        for {prettyMonth(month)}. The amounts below are the pre-scoring figures
                        {known(data.base_grand_total) ? ` (${rs(data.base_grand_total)} in total)` : ''} — they are not
                        what is payable. Finalizing is blocked until the scorecard reads again; use Refresh to retry.
                    </p>
                </div>
      }
            {/* The month's plan is not saved yet (owner 9-Oct-2026). Only the RSO
        payout has such a plan, so the staff tabs never show this. No figure
        on the page changes; a Finalize the server refuses for this reason
        puts the server's own words in the alert above. */}
            {isRso && !loading && !error && <PlanNotSavedNote planSource={data?.plan_source} />}
            {/* Paid by role (owner 1-Oct-2026): a saved RSO target of someone who
        was not an RSO when the month ended is not counted here; the payout of
        the role they held pays them. Named, so nobody leaves this list
        without a reason. Sent with live figures only. */}
            {isRso && !loading && !error && data?.not_rso?.length > 0 &&
      <div className="tgx-feedback" role="status">
                    <p>
                        Not on this RSO payout:{' '}
                        {data.not_rso.map((p) => `${p.rso_name || 'Name not recorded'} (${p.emp_code || '—'}) · ${notRsoRoleLabel(p.role)}`).join('; ')}.
                        {' '}{data.not_rso.length === 1 ? 'They were' : 'Each was'} not an RSO when {prettyMonth(month)} ended, so the
                        saved RSO target is not counted: incentive follows the role held.
                    </p>
                </div>
      }
            {totalChange && totalChange.month === month && totalChange.tab === tab &&
      <div className="tgx-feedback tgx-feedback--warning" role="status">
                    <p>
                        Grand total changed from {rs(totalChange.from)} to {rs(totalChange.to)} since the previous finalize
                        of {totalChange.label} incentive for {prettyMonth(totalChange.month)}. Review before paying out.
                    </p>
                    <Button label="Dismiss" variant="secondary" size="sm" onClick={() => setTotalChange(null)} />
                </div>
      }

            {/* class tabs */}
            <div className="tva-tabs" role="tablist" aria-label="Incentive class" data-phone-row="">
                {tabs.map((t, index) => <span


          ref={(node) => {tabRefs.current[t.v] = node;}}><Button label={










          t.label} key={t.v} role="tab" id={`payout-tab-${t.v}`} aria-selected={tab === t.v} tabIndex={tab === t.v ? 0 : -1} variant={tab === t.v ? 'secondary' : 'ghost'} size="sm" onKeyDown={onTabKeyDown(index)} onClick={() => selectTab(t.v)} /></span>

        )}
            </div>

            <div className="tva-tabpanel" role="tabpanel" id="payout-panel" aria-labelledby={`payout-tab-${tab}`}>
            {loading && <TargetLoadingState label="Computing payout" rows={8} />}
            {!loading && error &&
        <TargetLoadFailure title={`Could not load ${tabDef.label} incentive`} message={loadMessage}>
                    <Button label="Try again" variant="secondary" onClick={() => load()} disabled={payoutQ.isFetching} />
                </TargetLoadFailure>
        }

            {!loading && !error &&
        <>
                    {(() => {
            const all = data?.rows || [];
            const paid = all.filter((r) => r.total > 0);
            const avg = paid.length ? (data.grandTotal || 0) / paid.length : null;
            const unitCap = tabDef.unit.charAt(0).toUpperCase() + tabDef.unit.slice(1);
            return (
              <div className="tgx-kpis" data-phone-tiles="">
                                <Stat


                  label={phoneLabel(`Total incentive · ${prettyMonth(month)}`, twoUp && 'Total incentive')}

                  caption={(twoUp ? `${prettyMonth(month)} · ` : '') + (data?.scoring_unavailable ?
                  'Scorecard could not be read — no payable figure' :
                  data?.finalized && !live ?
                  `✓ Finalized${finalizedAt ? ` · ${finalizedAt}` : ''}` :
                  `Live estimate${computedTime ? ` · computed ${computedTime}` : ''}`)} value={rs(data?.grandTotal) == null ? null : rs(data?.grandTotal)} missing={rs(data?.grandTotal) == null ? "No data" : null} />
                
                                {all.length >= 1 &&
                <>
                                        <Stat


                    label={`${unitCap} paid`}
                    /* Nobody is KNOWN to be paid or unpaid while the
                       scorecard cannot be read: "0" would be a claim. */

                    caption={`of ${all.length} total`} value={(scoringUnavailable ? '—' : paid.length) == null ? null : scoringUnavailable ? '—' : paid.length} missing={(scoringUnavailable ? '—' : paid.length) == null ? "No data" : null} />
                  
                                        <Stat


                    label={`Avg / paid ${tabDef.unit}`}

                    caption="mean incentive" value={rs(avg) == null ? null : rs(avg)} missing={rs(avg) == null ? "No data" : null} />
                  
                                        {topEarner && topEarner.total > 0 &&
                  <Stat


                    label="Top earner"

                    caption={`${topEarner.name || '—'}${topEarner.branch_code ? ` · ${topEarner.branch_code}` : ''}`} value={rs(topEarner.total) == null ? null : rs(topEarner.total)} missing={rs(topEarner.total) == null ? "No data" : null} />

                  }
                                    </>
                }
                            </div>);

          })()}

                    {grand > 0 &&
          <Section
            id="tgx-by-head"
            ariaLabel="Incentive by head"
            title={<span className="tgx-sc-ttl"><IconChartBars size={15} /> Incentive by head</span>}
            sub={`share of ${rs(grand)} · ${prettyMonth(month)}`}
            defaultOpen>
            
                            <div className="tgx-bd-list">
                                {headTotals.length ?
              headTotals.map((h) =>
              <BreakdownBar key={h.key} label={h.label} value={h.value} total={grand} tone={h.tone} format={headRs(h.key)} />
              ) :
              <div className="tva-empty">No head breakdown.</div>}
                            </div>
                        </Section>
          }

                    {/* Hidden while the scorecard cannot be read, for the same reason
            "Incentive by head" above is: with every row total null there is
            no share to split, and a card of ₹0 bars beside a "—" grand total
            would show missing data as zero. The people are still listed, with
            "—" amounts, in "Payout by ..." below. */}
                    {allRows.length > 0 && !scoringUnavailable &&
          <Section
            id="tgx-by-showroom"
            ariaLabel="Incentive by showroom"
            footer={
            <Pager
              page={shPageSafe}
              pages={shPages}
              records={byShowroom.length}
              onGo={setShPage} />




            }
            title={<span className="tgx-sc-ttl"><IconStore size={15} /> Incentive by showroom</span>}
            sub={showroomSub}
            defaultOpen>
            
                            <div className="tgx-bd-list">
                                {!branchReady ?
              <div className="tva-empty">Resolving showrooms…</div> :

              <>
                                        {shroomRows.map((s) =>
                <ShowroomBar key={s.key} s={s} grand={grand} headDefs={headDefs} unit={tabDef.unit}
                allShowrooms={isAdmin}
                open={openShrooms.has(s.key)} onToggle={() => toggleShroom(s.key)} />
                )}
                                        {/* Always shown, on every page: it is part of the total. */}
                                        {unassigned &&
                <ShowroomBar key={unassigned.key} s={unassigned} grand={grand} headDefs={headDefs} unit={tabDef.unit}
                open={openShrooms.has(unassigned.key)} onToggle={() => toggleShroom(unassigned.key)} />
                }
                                        {shroomRows.length === 0 && !unassigned && <div className="tva-empty">No showroom breakdown.</div>}
                                    </>
              }
                            </div>
                            {branchReady && !rosterKnown &&
            <p className="tgx-bd-note" role="status">
                                    The showroom list could not be loaded, so only showrooms with {tabDef.unit}s on this payout are listed.
                                </p>
            }
                            {branchReady && unreconciled !== null && unreconciled !== 0 &&
            <p className="tgx-bd-note" role="status">
                                    The payout rows add up to {rs(breakdown.total)}, {rs(Math.abs(unreconciled))} {unreconciled > 0 ? 'short of' : 'above'} the
                                    {' '}{rs(grand)} grand total. Refresh, and check the CSV before paying out.
                                </p>
            }
                            {branchReady && breakdown.missing > 0 &&
            <p className="tgx-bd-note" role="status">
                                    {breakdown.missing} {tabDef.unit}{breakdown.missing === 1 ? '' : 's'} came back without an incentive figure and {breakdown.missing === 1 ? 'is' : 'are'} not counted in any showroom total.
                                </p>
            }
                        </Section>
          }

                    <Section
            id="tgx-payout-list"
            backgroundError={payoutQ.backgroundError}
            updatedAt={payoutQ.updatedAt}
            onRetry={load}
            retrying={payoutQ.isFetching}
            footer={
            <Pager
              page={validPage}
              pages={pageCount}
              records={rows.length}
              onGo={setPage} />




            }
            title={`Payout by ${tabDef.label}`}
            sub={`${rows.length} ${tabDef.unit}${rows.length === 1 ? '' : 's'} · ${prettyMonth(month)}`}
            right={
            <SearchField
              value={q}
              onChange={setQ}
              placeholder="Search name, emp code or showroom"
              label="Search payout rows" />

            }>
            
                        {rows.length === 0 ?
            <div className="tva-empty">
                                {q ? `No match for “${q}”.` :
              isRso ? 'No RSO incentive for this month — set targets + incentive config first.' :
              `No ${tabDef.label} incentive for this month — set store targets + Staff incentive config first.`}
                            </div> :

            <>
                                <div className="tva-perf-columns tva-perf-columns--payout" aria-hidden="true">
                                    <span>Emp code</span>
                                    <span>Name</span>
                                    <span>Showroom</span>
                                    <span className="tva-perf-columns__right">Actual</span>
                                    <span className="tva-perf-columns__right">Final</span>
                                    <span className="tva-perf-columns__right">Incentive</span>
                                    <span />
                                </div>
                                <div className="tva-rso-list">
                                    {pageRows.map((r) =>
                <PayRow key={r.rso_key} row={r} headDefs={headDefs} open={openKeys.has(r.rso_key)} onToggle={() => toggle(r.rso_key)} />
                )}
                                </div>
                            </>
            }
                        <p className="tva-card__hint">
                            {isRso ?
              data?.finalized && !live ?
              <>Saved snapshot — finalized payout for {prettyMonth(month)} (frozen). {isAdmin && '“Re-finalize” recomputes and saves again; “View live” shows current numbers.'}{isSuperAdmin && UNDO_HINT}</> :
              <>Live — RSO incentive config (slabs + gates + tag bonus + special tags + kitty negative cut{billRule ? ' + Kitty on bill' : ''}) × actual sales/kitty/collection.{shareHeads.length > 0 ? ` ${shareHeads.join(' and ')} slab${shareHeads.length === 1 ? ' is' : 's are'} picked by showroom share.` : ''} {isAdmin && '“Finalize & Save” freezes the month’s payout.'}</> :
              data?.finalized && !live ?
              <>Saved snapshot — finalized {tabDef.label} payout for {prettyMonth(month)} (frozen). {isAdmin && '“Re-finalize” recomputes and saves again; “View live” shows current numbers.'}{isSuperAdmin && UNDO_HINT}</> :
              <>Live — each {tabDef.unit} earns on their showroom’s performance: Sale ach%, Diamond/Antique (% of total sale), Kitty ach% × Staff incentive config slabs. Gate: store sale &lt; 80% → Diamond &amp; Antique drop one slab. {isAdmin && '“Finalize & Save” freezes the month; edit slabs via “Staff config”.'}</>}
                        </p>
                    </Section>
                </>
        }
            </div>

            <ConfirmDialog
        open={confirmFinalize}
        tone="primary"
        title={`${data?.finalized ? 'Re-finalize' : 'Finalize'} ${tabDef.label} incentive — ${prettyMonth(month)}?`}
        message={`Showing ${allRows.length} ${tabDef.unit}${allRows.length === 1 ? '' : 's'} with a ${data?.finalized && !live ? 'saved snapshot' : 'live'} total of ${rs(data?.grandTotal)}. Finalizing recomputes and freezes the payout snapshot for ${prettyMonth(month)}; Re-finalize can update it later.`}
        confirmLabel="Finalize & save"
        busy={finalizing}
        fallbackFocusRef={finalizeRef}
        onCancel={() => {if (!finalizePending.current) setConfirmFinalize(false);}}
        onConfirm={finalize} />

            {/* Owner 16-Oct-2026: Undo finalize asks for a reason, as Unlock does; it is recorded with the removed snapshot. */}
            <ConfirmWithReasonDialog
        open={confirmUndo}
        tone="danger"
        title={undoText.title}
        message={undoText.message}
        confirmLabel="Undo finalize"
        reasonLabel="Reason (required)"
        placeholder="Recorded with your name in the change history."
        maxLength={TARGET_REASON_MAX}
        error={undoRefusal || undefined}
        busy={undoing}
        onCancel={() => {if (!undoPending.current) setConfirmUndo(false);}}
        onConfirm={undoFinalize} />

        </Surface>);

}