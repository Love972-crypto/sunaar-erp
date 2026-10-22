import { compactRs, fullN, fullRs } from '../../utils/numberFormat.js';
import { istTimestamp, REPORT_TIME_ZONE } from '../../utils/csv.js';
import {
    payoutBillList, payoutBillSummary, payoutCarryWindowText, payoutKittyCarries, payoutReportColumns, payoutShareText, payoutTargetText,
} from './targetEditorModel.js';
import { payoutRowFace, payoutRs } from './payoutRowFace.js';

/* Incentive (₹): the words an opened payout row shares with "Download
   Excel", the what-if lines, and the five sheets of that file.

   Owner 22-Oct-2026, 10:30 IST: "Download CSV" gives one sheet. Another
   sheet must carry each person's full details, exactly what the opened row
   shows, and "agar ye karoge to itna ho jayega": what they (or their
   showroom) must do to reach the next slab and how much the incentive then
   becomes, on the page too. "abhi jese download ho rha h wo to chahiye he
   chahiye": the CSV stays exactly as it is.
   Owner 22-Oct-2026, 10:50 IST, the spec of the what-if: "agar store 80% kr
   leta to is value pr kitna earn hota · agar 5 pr ye mil rha h to 10 pr
   kitna milta, 11 pr kitna · or ese har incentive pr chahiye, UI me bhi or
   Excel me bhi, sabhi conditions ko leke · bs special tag jese mt krna ·
   haa agar usne becha h to dikh to rha h, or report me abhi aa jaye sb jo
   ki already h".
   Owner 22-Oct-2026, 11:05 IST, who sees it: everyone we pay an incentive
   to, RSO too, and not only the store target: in their incentive every slab
   there is and every condition there is, what the incentive would be if it
   were fulfilled, scoring in it when scoring is on, "with every
   possibility", and "kal ko change ho to ye uske hisab se khud ko adjust kr
   le". Same in Excel.

   So every slab-based head gets its whole ladder ("is value par": what each
   slab pays on the value the head is paid on today, what the head and the
   whole incentive come to if that slab is reached, with today's conditions
   and with every condition met), every condition that works against the
   person today says what they would earn if it were met, the person gets
   "every condition met" and "top slab on every head" figures (and at the
   best scoring tier when scored), and while the month runs each higher slab
   says what must be added to reach it and what it then pays. Special tags
   and Kitty on bill get no ladder: they are shown as they are.

   The what-if figures are worked out on the server (row.what_if): only the
   server has the ladders and gates of the month's plan. Every viewer of a
   row is sent that row's what-if (the rows are already scoped: an RSO login
   gets its own row only); the plan screen itself stays admin-only. This
   module only WORDS them; it never computes a payout figure. Nothing here
   assumes a count: any number of heads, slabs, Kitty cycles, conditions and
   scoring tiers is worded as it arrives, so a plan edited tomorrow reads
   right with no code change. The page and the Excel both word a row from
   here (the gate notes, the window labels, a head's line, a cycle's line,
   the scoring words, the ladder and the if-met lines), so the screen and the
   file cannot drift.

   Pure: no DOM and no JSX, so node tests import it. */

const known = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
/* The page's own rupee format: whole rupees, Indian grouping, "—" unknown. */
const rs = payoutRs;
const num = (value) => (known(value) ? Number(value) : null);
const r2 = (value) => Math.round(Number(value) * 100) / 100;
const list = (value) => (Array.isArray(value) ? value.filter(Boolean) : []);
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* A figure that can be below zero, the minus before the ₹ ("−₹5,000"), as
   the carry lines write it; a negative that rounds to ₹0 reads ₹0. */
const signedRs = (value) => {
    if (!known(value)) return '—';
    const number = Number(value);
    const shown = rs(Math.abs(number));
    return number < 0 && shown !== rs(0) ? `−${shown}` : shown;
};

/* ─── the opened row's words (moved from the page, 22-Oct-2026) ──────── */

/** "2026-07-01".."2026-07-10" → "1–10 Jul" (period window label). */
export const payoutWindowLabel = (from, to) => {
    const d1 = Number(String(from).slice(8, 10)), d2 = Number(String(to).slice(8, 10));
    const mon = new Date(`${String(to).slice(0, 7)}-01T00:00:00`).toLocaleString('en-IN', { month: 'short' });
    return `${d1}–${d2} ${mon}`;
};

/* Gate metric slugs → owner-readable labels. The saved note strings
   ("kitty_vs_store_kitty < 80%", "collection ≥ 100% ↑1") are PARSED for
   display only — works for live rows and old finalized snapshots alike. */
const GATE_LABEL = {
    kitty_vs_store_kitty: 'Showroom kitty',
    collection: 'Collection',
    store_total_sale: 'Store sale',
    store_category_sale: 'Store category sale',
};
/* Gates measured on the showroom, not on the RSO's own figures: for an RSO
   who sold in two or more showrooms the engine pools those showrooms. */
const SHOWROOM_GATES = new Set(['kitty_vs_store_kitty', 'store_total_sale', 'store_category_sale']);
const GATE_NOTE = /^(\S+)\s*(<|≥)\s*([\d.]+)\s*%(?:\s*↑(\d+))?$/;

/** The showrooms an RSO who moved sold in, "QA1 + QA2". */
export const payoutShowroomCodes = (showrooms) => (showrooms || []).map((s) => s.code).join(' + ');

/** One gate note of a head in words: { dir: 'up' | 'down', text }. */
export const payoutGateInfo = (s, showrooms) => {
    const m = GATE_NOTE.exec(String(s || '').trim());
    if (!m) return { dir: 'down', text: s };
    const where = showrooms?.length > 1 && SHOWROOM_GATES.has(m[1]) ? ` (${payoutShowroomCodes(showrooms)})` : '';
    const name = (GATE_LABEL[m[1]] || m[1].replace(/_/g, ' ')) + where;
    return m[2] === '<'
        ? { dir: 'down', text: `${name} was below ${m[3]}% → slab down` }
        : { dir: 'up', text: `${name} crossed ${m[3]}% → slab up` };
};

/** The gate note line as the panel prints it: "▼ Store sale was below 80% → slab down". */
export const payoutGateLine = (note, showrooms) => {
    const gi = payoutGateInfo(note, showrooms);
    return `${gi.dir === 'up' ? '▲' : '▼'} ${gi.text}`;
};

/** The card an RSO who sold in two or more showrooms gets (the engine sends
 *  row.showrooms only then): which showrooms and when, and that the figures
 *  are added up on the emp code. null for everyone else. */
export const payoutShowroomsWorkedText = (row) => {
    if (!(row?.showrooms?.length > 1)) return null;
    /* A slab picked by showroom share (owner 9-Oct-2026) is one more showroom
       check, pooled over the same showrooms; named only when this row has one. */
    const shareBasis = Object.values(row.heads || {}).some((head) => head?.basis === 'showroom_share');
    return {
        title: `Worked in ${row.showrooms.length} showrooms this month`,
        text: `${row.showrooms.map((s) => `${s.code} ${payoutWindowLabel(s.from, s.to)}`).join(' · ')}. Sales, Kitty, collection and scoring`
            + ` are added up on emp code ${row.emp_code ?? ''}, and the showroom checks (store sale, ${shareBasis ? 'showroom share, ' : ''}showroom Kitty, manual scores) use`
            + ' these showrooms together.',
    };
};

/* What a head paid, after its target line: slab, tag bonus, special, cut. */
const headBits = (h) => {
    const bits = [];
    if (h.slab_pay) bits.push(`slab ${rs(h.slab_pay)}${h.slab_rate != null ? ` @${h.slab_rate}%` : ''}`);
    if (h.tag_bonus_pay) bits.push(`tag bonus +${rs(h.tag_bonus_pay)}`);
    if (h.special_pay) bits.push(`special ${rs(h.special_pay)}`);
    if (h.negative_cut) bits.push(`pay ${rs(h.pay)} − cut ${rs(h.negative_cut)}`);
    return bits;
};

/** The line under a head's name in the opened row (HeadLine). Reading rule
 *  shown to users: ach% GROSS (actual) par, paisa NET par. A showroom-share
 *  head (owner 9-Oct-2026) reads from the share in full rupees: the share
 *  decides the slab, so the two figures behind it must divide to it. A Kitty
 *  carry head that lists its cycles is paid cycle by cycle, so its month net
 *  is not "paid on this" (owner 16-Oct-2026). */
export const payoutHeadSubText = (h, label, showrooms) => {
    if (!h) return '';
    const share = h.basis === 'showroom_share';
    const paidByCycle = payoutKittyCarries(h) && h.periods?.length > 0;
    const netDiffers = known(h.net_value) && Number(h.net_value) !== Number(h.actual);
    let text = '';
    if (share) text += payoutShareText(h, label, rs, showrooms?.length > 1 ? payoutShowroomCodes(showrooms) : '');
    if (!share && h.target != null) {
        text += `target ${payoutTargetText(h, compactRs)} · achieved ${known(h.actual) ? compactRs(h.actual) : 'not reported'}`;
        if (h.achievement_pct != null) text += ` (${h.achievement_pct}%)`;
        if (netDiffers) text += ` · net ${compactRs(h.net_value)}${paidByCycle ? '' : ' ← paid on this'}`;
    }
    if (!share && h.target == null && h.actual != null) text += `value ${known(h.actual) ? compactRs(h.actual) : 'not reported'}`;
    const bits = headBits(h);
    if (bits.length > 0) text += ` · ${bits.join(' · ')}`;
    return text;
};

/** One Kitty window's line of a Fixed % or Previous-slab month (K ≥ 2): its
 *  target, achievement, net, and its slab or its cut. A carry month's window
 *  reads payoutCarryWindowText instead. */
export const payoutPeriodText = (p) => {
    const netDiffers = known(p.net_value) && Number(p.net_value) !== Number(p.actual);
    let text = `target ${known(p.target) ? compactRs(p.target) : 'not set'} · achieved ${known(p.actual) ? compactRs(p.actual) : 'not reported'} (${p.achievement_pct ?? ''}%)`;
    if (netDiffers) text += ` · net ${compactRs(p.net_value)}`;
    if (p.negative_cut > 0 || Number(p.net_value) < 0) {
        text += ` · cut −${rs(p.negative_cut)}`;
        if (p.cut_rate != null) text += ` @${p.cut_rate}%${p.cut_from_period ? ` (P${p.cut_from_period} slab)` : ''}`;
    } else if (p.slab_rate != null) text += ` → slab ${p.slab_rate}%`;
    return text;
};

export const PAYOUT_STALE_NOTE = 'Period data is syncing — showing the monthly figure for now (switches to period-wise automatically on the next sync).';
export const payoutReconcileNote = (reconcile) => `⚠ Period net ${compactRs(reconcile.periods_net)} ≠ month net ${compactRs(reconcile.month_net)} — sync catch-up pending; verify before finalizing.`;

/* ─── scoring words (moved from the page, 22-Oct-2026) ──────────────── */

export const PERCENT_ACTUAL_PARAMS = new Set([
    'bill_vs_bandhan',
    'gap_ratio',
    'kitty_upsell',
    'mystery_audit',
    'data_fill_rate',
]);

export const scoreNumber = (value, maximumFractionDigits = 1) => {
    if (value == null || value === '') return '—';
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    return number.toLocaleString('en-IN', { maximumFractionDigits });
};

export const scorePct = (value, preserveHighPrecision = false) => {
    const number = Number(value);
    if (value == null || !Number.isFinite(number)) return '—';
    const maximumFractionDigits = preserveHighPrecision || Math.abs(number) < 100 ? 1 : 0;
    return `${scoreNumber(number, maximumFractionDigits)}%`;
};

const isPercentageActual = (param) =>
    Number(param.section) === 1 && (
        param.source === 'manual' || PERCENT_ACTUAL_PARAMS.has(param.param_key));

export const scoringMetricDetail = (param) => {
    if (Number(param.section) === 2) {
        return {
            display: `Actual ${scoreNumber(param.actual)} · Target ${scoreNumber(param.target)}`,
            title: `Actual ${fullN(param.actual, 1)}; target ${fullN(param.target, 1)}`,
        };
    }

    if (isPercentageActual(param)) {
        return {
            display: `Actual ${scorePct(param.actual, true)} · Target ${scorePct(param.target_pct, true)}`,
            title: `Actual ${scorePct(param.actual, true)}; target ${scorePct(param.target_pct, true)}`,
        };
    }

    const targetValue = Number(param.base || 0) * Number(param.target_pct || 0) / 100;
    return {
        display: `Actual ${compactRs(param.actual)} · Target ${compactRs(targetValue)}`,
        title: `Actual ${fullRs(param.actual)}; target ${fullRs(targetValue)} (${scorePct(param.target_pct, true)} of ${fullRs(param.base)})`,
    };
};

export const scoringState = (value) => {
    const achievement = Number(value);
    if (value == null || !Number.isFinite(achievement)) {
        return { className: 'is-na', label: 'Not scored' };
    }
    if (achievement >= 100) {
        return { className: 'is-good', label: 'Target met' };
    }
    return { className: 'is-bad', label: 'Below target' };
};

/** A scoring parameter's name; a showroom-level parameter the engine read
 *  over two or more showrooms (an RSO who moved mid-month) names them. */
export const scoringParamLabel = (param) => (param.showrooms?.length > 1 ? `${param.label} · ${param.showrooms.join(' + ')}` : param.label);

/** The words of the "Scorecard could not be read" / "Scoring unavailable"
 *  block of an opened row without scoring parameters. */
export const payoutScoringUnavailableText = (row) => ({
    title: row?.scoring_unavailable ? 'Scorecard could not be read' : 'Scoring unavailable',
    text: row?.scoring_unavailable
        ? `The scored payout cannot be worked out, so no incentive is shown for this month. Before scoring this row came to ${rs(row?.base_incentive)} — that is not the amount to pay. Refresh to try again.`
        : 'No active scoring parameters were returned for this payout.',
});

/* ─── what-if: the slab ladder (owner 22-Oct-2026) ───────────────────── */

/** The note under the ladder and the if-met lines, and on top of those
 *  sheets: what every what-if figure assumes. Integration 22-Oct-2026: the
 *  server's "add ₹…" figures re-read every condition and the scorecard with
 *  the added amount (as the engine itself would), while a slab reached or a
 *  condition met adds no rupee and stays at today's scoring %; the note says
 *  so, rather than "everything else stays as it is". */
export const PAYOUT_WHAT_IF_NOTE = 'Every what-if figure starts from today\'s figures. A slab reached or a condition met changes no amount '
    + 'and keeps today\'s scoring % (unless the line names a scoring tier). An "add ₹…" figure adds that amount the ordinary way '
    + '(sale not on a special tag, new Kitty New Value, collection) and re-reads every condition and the scoring with it. '
    + 'Special tags and Kitty on bill are paid as shown and have no ladder. A running month can still move.';

/* What the rate is applied to ("is value par"), per value_kind. A kind this
   page does not know reads "today's value". */
const VALUE_WORDS = {
    own_sale: 'own sale less special-tag sale',
    kitty_net: 'Kitty net (New Value less PreMature)',
    kitty_final: 'each cycle\'s Final Value',
    collection: 'collection',
    store_sale: 'the showroom\'s sale',
    store_category_sale: 'the showroom\'s {label} sale',
    store_kitty_net: 'the showroom\'s Kitty net',
};
/* The value word on a Kitty cycle's own line. */
const CYCLE_VALUE_WORD = { kitty_final: 'Final Value', kitty_net: 'net' };

/* A slab's rate as its ladder writes it: 0.3% or a flat ₹2,000. */
const rateText = (rate, rateType) => (!known(rate) ? 'no slab' : rateType === 'flat' ? rs(rate) : `${Number(rate)}%`);

/** "Paid on own sale less special-tag sale: ₹5,43,017 today." — the value
 *  each slab's pay on the ladder is worked on. */
export const payoutLadderValueText = (ladder, label = '') => {
    const words = (VALUE_WORDS[ladder?.value_kind] || 'today\'s value').replace('{label}', label || 'category');
    const parts = list(ladder?.parts);
    if (parts.some((part) => part.period)) return `Paid on ${words}; a cycle that has not started or is below zero pays no slab.`;
    const part = parts[0];
    const slabs = list(part?.slabs);
    if (slabs.length && slabs.every((slab) => slab.rate_type === 'flat')) {
        return `Each slab pays a flat amount${part && known(part.value) ? ` (${words} today: ${signedRs(part.value)})` : ''}.`;
    }
    if (!part || !known(part.value)) return `Paid on ${words} (not reported).`;
    if (part.negative) return `Paid on ${words}: ${signedRs(part.value)} today, below zero, so no slab pays on it.`;
    return `Paid on ${words}: ${rs(part.value)} today.`;
};

/** "P1 · 1–10 Oct" for a Kitty cycle part; '' for a head's single part. */
export const payoutPartLabel = (part) => (part?.period ? `P${part.period.no} · ${payoutWindowLabel(part.period.from, part.period.to)}` : '');

/* "starts 21 Oct" for a cycle not started yet. */
const startsText = (from) => {
    const match = /^\d{4}-(\d{2})-(\d{2})/.exec(String(from ?? ''));
    return match ? `starts ${Number(match[2])} ${MONTH_SHORT[Number(match[1]) - 1]}` : 'not started yet';
};

/** A Kitty cycle's heading over its ladder: 'P1 · 1–10 Oct · Final Value
 *  ₹99,000', '… · running', 'P3 · 21–31 Oct · starts 21 Oct', or a cycle
 *  below zero '… · Final Value −₹6,000, below zero: no slab pays'. '' for a
 *  head's single part. */
export const payoutPartTitle = (ladder, part) => {
    if (!part?.period) return '';
    const head = payoutPartLabel(part);
    if (part.period.not_started) return `${head} · ${startsText(part.period.from)}`;
    const word = CYCLE_VALUE_WORD[ladder?.value_kind] || 'value';
    const value = known(part.value) ? `${word} ${signedRs(part.value)}` : `${word} not reported`;
    const below = part.negative ? ', below zero: no slab pays' : '';
    return `${head} · ${value}${below}${part.period.running ? ' · running' : ''}`;
};

/* The slab a part's ladder numbers `no`, with its rate: 'Slab 2 (0.25%)'. */
const slabWithRate = (part, no) => {
    const slab = list(part?.slabs).find((item) => Number(item.no) === Number(no));
    return slab ? `Slab ${no} (${rateText(slab.rate, slab.rate_type)})` : `Slab ${no}`;
};

/* "If this slab is reached": what the part then pays and the person's
   incentive. When a condition moves the slab paid off the one reached, it
   names the slab paid: 'pays ₹1,358 at Slab 2 (0.25%)'. */
const ifReachedWords = (part, slab, paidNo, pay, total) => {
    if (part?.period?.not_started) return { pays: '—', total: '' };
    if (!known(pay)) return { pays: '—', total: known(total) ? `incentive ${signedRs(total)}` : '' };
    const moved = known(paidNo) && Number(paidNo) !== Number(slab?.no);
    return {
        pays: `pays ${signedRs(pay)}${moved ? ` at ${slabWithRate(part, paidNo)}` : ''}`,
        total: known(total) ? `incentive ${signedRs(total)}` : '',
    };
};

/** Words of one ladder row (a slab of a head part), for the page table and
 *  the sheet: { slab, needs, rate, onValue, status, reach, ifReached,
 *  ifReachedAllMet }.
 *    slab    'Slab 3'
 *    needs   '≥ 90% of target' (own or store target), 'share ≥ 8%' (share),
 *            '≥ 50% of the cycle target' (a Kitty cycle)
 *    rate    '0.3%' or a flat '₹2,000'
 *    onValue this slab's own rate on today's value ('—' when none pays)
 *    status  'paid today', 'reached (−1 slab)' (the slab the measure reached
 *            when a condition moved the paid one; 'reached' when no slab
 *            pays on a value below zero), else ''
 *    reach   while the month (cycle) runs, for a slab above the one reached:
 *            'add ₹1,23,457 → pays ₹2,400 · incentive ₹36,613', else ''
 *    ifReached / ifReachedAllMet
 *            { pays: 'pays ₹1,358 at Slab 2 (0.25%)', total: 'incentive ₹36,071' }:
 *            this slab reached on today's value, with today's conditions /
 *            with every condition met. */
export const payoutLadderRowText = (ladder, part, slab) => {
    const from = `${Number(slab?.from_pct)}%`;
    const needs = ladder?.measure === 'share' ? `share ≥ ${from}`
        : part?.period ? `≥ ${from} of the cycle target` : `≥ ${from} of target`;
    const ahead = part?.period?.not_started === true;
    const no = Number(slab?.no);
    const paid = num(part?.paid), reached = num(part?.reached);
    let status = '';
    if (!ahead && paid != null && no === paid) status = 'paid today';
    else if (!ahead && reached != null && no === reached) {
        if (paid == null) status = 'reached';
        else if (reached !== paid) {
            const shift = paid - reached;
            status = `reached (${shift > 0 ? '+' : '−'}${Math.abs(shift)} slab${Math.abs(shift) === 1 ? '' : 's'})`;
        }
    }
    const reach = !ahead && known(slab?.more)
        ? `add ${rs(slab.more)}${known(slab.pays_after) ? ` → pays ${signedRs(slab.pays_after)}` : ''}${known(slab.total_after) ? ` · incentive ${signedRs(slab.total_after)}` : ''}`
        : '';
    return {
        slab: `Slab ${slab?.no}`,
        needs,
        rate: rateText(slab?.rate, slab?.rate_type),
        onValue: !ahead && !part?.negative && known(slab?.pay_on_value) ? rs(slab.pay_on_value) : '—',
        status,
        reach,
        ifReached: ifReachedWords(part, slab, slab?.paid_if_reached, slab?.pay_if_reached, slab?.total_if_reached),
        ifReachedAllMet: ifReachedWords(part, slab, slab?.paid_if_reached_all_met, slab?.pay_if_reached_all_met, slab?.total_if_reached_all_met),
    };
};

/* Whether "if reached, all conditions met" says something the plain "if
   reached" does not, on this slab. */
const allMetDiffers = (slab) => ['paid_if_reached', 'pay_if_reached', 'total_if_reached']
    .some((key) => String(num(slab?.[key])) !== String(num(slab?.[`${key}_all_met`])));

/** The page's ladder of one head: one block per part (a Kitty month with
 *  cycles has one per cycle, titled with the cycle and its value today),
 *  one row per slab, whatever count the plan has. `hasMet` is whether the
 *  "if reached, all conditions met" column says anything the "if reached"
 *  one does not (a head with no condition shows one column). */
export const payoutLadderView = (ladder, label = '') => {
    const parts = list(ladder?.parts);
    const cycles = parts.some((part) => part.period);
    const hasMet = parts.some((part) => list(part.slabs).some(allMetDiffers));
    const blocks = parts.map((part, index) => ({
        key: part.period ? `p${part.period.no}` : `part${index}`,
        title: payoutPartTitle(ladder, part),
        notStarted: part.period?.not_started === true,
        rows: list(part.slabs).map((slab, at) => {
            const text = payoutLadderRowText(ladder, part, slab);
            return { key: `${slab.no ?? at}`, ...text, paid: text.status === 'paid today', reached: text.status.startsWith('reached') };
        }),
    }));
    return { cycles, hasMet, valueText: payoutLadderValueText(ladder, label), blocks };
};

/* ─── what-if: if a condition were met ────────────────────────────────── */

const CATEGORY_LABEL = { diamond: 'Diamond', antique: 'Antique' };
const HEAD_CATEGORY = { diamond: 'diamond', antique: 'antique' };

/* How many slabs an up-gate would lift, from the slabs its changes move. */
const slabsUp = (scenario) => {
    const steps = list(scenario?.changes)
        .map((change) => (known(change?.slab_to) && known(change?.slab_from) ? Number(change.slab_to) - Number(change.slab_from) : null))
        .filter((step) => step != null && step > 0);
    const most = steps.length ? Math.max(...steps) : null;
    return most === 1 ? 'one slab up' : most > 1 ? `${most} slabs up` : 'slab up';
};

/** The condition alone: 'If store sale had reached 80%', 'If MMK's Diamond
 *  sale had reached 80% of target', 'If showroom Kitty had reached 80%',
 *  'If your collection had reached 75%'; an up-gate not met today adds
 *  '(one slab up)'. A metric this page does not know reads its slug in
 *  words. */
export const payoutGateCondition = (scenario) => {
    const at = `${Number(scenario?.threshold_pct)}%`;
    const showrooms = list(scenario?.showrooms);
    const codes = showrooms.join(' + ');
    const pooled = showrooms.length > 1 ? ` (${codes})` : '';
    let what;
    switch (scenario?.metric) {
    case 'store_total_sale': what = `If store sale${pooled} had reached ${at}`; break;
    case 'store_category_sale': {
        const category = CATEGORY_LABEL[scenario.category] || 'category';
        what = showrooms.length > 1 ? `If the ${category} sale of ${codes} had reached ${at} of target`
            : showrooms.length === 1 ? `If ${codes}'s ${category} sale had reached ${at} of target`
                : `If the showroom's ${category} sale had reached ${at} of target`;
        break;
    }
    case 'kitty_vs_store_kitty': what = `If showroom Kitty${pooled} had reached ${at}`; break;
    case 'collection': what = `If your collection had reached ${at}`; break;
    case 'store_sale_80': what = `If store sale had reached ${at}`; break;
    default: what = `If ${String(scenario?.metric ?? 'the condition').replace(/_/g, ' ')} had reached ${at}`;
    }
    return scenario?.dir === 'up' ? `${what} (${slabsUp(scenario)})` : what;
};

/** What must be added to meet it, while the month runs: 'MMK needs
 *  ₹45,00,000 more', '₹30,000 more collection needed'; '' otherwise. */
export const payoutGateNeeds = (scenario) => {
    if (!known(scenario?.more)) return '';
    if (scenario.metric === 'collection') return `${rs(scenario.more)} more collection needed`;
    const showrooms = list(scenario.showrooms);
    return showrooms.length ? `${showrooms.join(' + ')} needs ${rs(scenario.more)} more` : `needs ${rs(scenario.more)} more`;
};

/* The rate type of a head's slab, from the ladder the server sent with the
   row (a flat ₹ slab is written ₹2,000, never 2000%). */
const slabRateType = (heads, headKey, periodNo, slabNo) => {
    const ladder = list(heads).find((item) => item.head === headKey);
    const parts = list(ladder?.parts);
    const part = parts.find((item) => (periodNo == null ? !item.period : item.period?.no === periodNo)) || parts[0];
    return list(part?.slabs).find((slab) => Number(slab.no) === Number(slabNo))?.rate_type || 'pct';
};

/** The changes of a gate scenario or a Combined entry in words:
 *  'Diamond slab 0.25% → 0.3%: ₹1,358 → ₹1,629 · Kitty P1 8.5% → 10%: ₹8,415 → ₹9,900'. */
export const payoutChangesText = (changes, { headLabels = {}, heads = [] } = {}) => {
    const items = list(changes);
    if (!items.length) return 'no head\'s pay changes on today\'s figures';
    return items.map((change) => {
        const label = headLabels[change.head] || String(change.head ?? '').replace(/_/g, ' ');
        const fromRate = rateText(change.rate_from, slabRateType(heads, change.head, change.period_no, change.slab_from));
        const toRate = rateText(change.rate_to, slabRateType(heads, change.head, change.period_no, change.slab_to));
        const name = change.period_no != null ? `${label} P${change.period_no}` : `${label} slab`;
        /* A tag bonus that switches on at its slab, and a Kitty cut, that the
           change moves too (sent as bonus_ / cut_from and _to only then). */
        const bonus = known(change.bonus_from) && known(change.bonus_to) ? `, tag bonus ${signedRs(change.bonus_from)} → ${signedRs(change.bonus_to)}` : '';
        const cut = known(change.cut_from) && known(change.cut_to) ? `, cut ${signedRs(change.cut_from)} → ${signedRs(change.cut_to)}` : '';
        return `${name} ${fromRate} → ${toRate}: ${signedRs(change.from)} → ${signedRs(change.to)}${bonus}${cut}`;
    }).join(' · ');
};

/* What one change moves a head's whole amount by: its slab pay, its tag
   bonus, less its cut. */
const changeDelta = (change) => (Number(change.to) || 0) - (Number(change.from) || 0)
    + (known(change.bonus_from) && known(change.bonus_to) ? Number(change.bonus_to) - Number(change.bonus_from) : 0)
    - (known(change.cut_from) && known(change.cut_to) ? Number(change.cut_to) - Number(change.cut_from) : 0);

/* 'Incentive ₹36,071 → ₹39,212 (+₹3,141)', or 'Incentive stays ₹36,071'.
   A scored row also names the figure before scoring, so the head changes
   (which are before scoring) add up to it. A condition's line (`onToday`)
   says its figure is on today's figures: the "needs ₹X more" beside it is
   how far the showroom is from the condition, not an amount that, once
   added, gives this incentive (added sale also moves a showroom share). */
const ON_TODAY = ' on today\'s figures';
const resultText = (entry, { onToday = false } = {}) => {
    const from = num(entry?.total_from), to = num(entry?.total_to);
    if (from == null || to == null) return 'Incentive then not worked out';
    const gain = known(entry?.gain) ? Number(entry.gain) : r2(to - from);
    let text = signedRs(from) === signedRs(to)
        ? `Incentive stays ${signedRs(from)}`
        : `Incentive ${signedRs(from)} → ${signedRs(to)} (${gain < 0 ? '−' : '+'}${rs(Math.abs(gain))})${onToday ? ON_TODAY : ''}`;
    const baseFrom = num(entry?.base_from), baseTo = num(entry?.base_to);
    if (baseFrom != null && baseTo != null && (signedRs(baseFrom) !== signedRs(from) || signedRs(baseTo) !== signedRs(to))) {
        text += signedRs(baseFrom) === signedRs(baseTo)
            ? ` · before scoring ${signedRs(baseFrom)}`
            : ` · before scoring ${signedRs(baseFrom)} → ${signedRs(baseTo)}`;
    }
    return text;
};

/** Words of one gate scenario: { what, effect, result }
 *    what   'If store sale had reached 80% (now 72.1%; MMK needs ₹45,00,000 more)'
 *    effect 'Diamond slab 0.25% → 0.3%: ₹1,358 → ₹1,629 · Antique / PJWS slab …',
 *           a Kitty cycle 'Kitty P1 8.5% → 10%: ₹8,415 → ₹9,900'
 *    result 'Incentive ₹36,071 → ₹39,212 (+₹3,141) on today's figures', or 'Incentive stays ₹36,071'
 *  `heads` (the row's what_if.heads) names a flat slab's rate in ₹. */
export const payoutGateScenarioText = (scenario, { headLabels = {}, heads = [] } = {}) => {
    const now = known(scenario?.now_pct) ? `now ${Number(scenario.now_pct)}%` : '';
    const needs = payoutGateNeeds(scenario);
    const extra = [now, needs].filter(Boolean).join('; ');
    return {
        what: `${payoutGateCondition(scenario)}${extra ? ` (${extra})` : ''}`,
        effect: payoutChangesText(scenario?.changes, { headLabels, heads }),
        result: resultText(scenario, { onToday: true }),
    };
};

/* The person-level "everything fulfilled" figures, by key. A key this page
   does not know reads in words. */
const COMBINED_WHAT = {
    all_conditions: 'If every condition were met',
    all_top: 'Top slab on every head, every condition met',
    all_top_best_score: 'Top slab on every head, every condition met, best scoring tier',
};

/** Words of one Combined entry: { what, effect, result }
 *    what   'If every condition were met' / 'Top slab on every head, every
 *           condition met' / '… , best scoring tier (payout 120%)'
 *    effect the changes, as for a gate scenario
 *    result 'Incentive ₹36,071 → ₹52,400 (+₹16,329)' */
export const payoutCombinedText = (combined, { headLabels = {}, heads = [] } = {}) => {
    let what = COMBINED_WHAT[combined?.key] || `If ${String(combined?.key ?? 'everything').replace(/_/g, ' ')}`;
    if (combined?.key === 'all_top_best_score' && known(combined.payout_pct)) what += ` (payout ${Number(combined.payout_pct)}%)`;
    return { what, effect: payoutChangesText(combined?.changes, { headLabels, heads }), result: resultText(combined) };
};

/* A head's gate note → the scenario that meets it. The note is the engine's
   own string ("store_total_sale < 80%"; a staff head's "store sale < 80%"),
   matched by metric, direction and threshold, and for a store category gate
   by the head's category. An up note is a reward already met: it has no
   scenario. */
const noteGate = (note) => {
    const text = String(note || '').trim();
    const match = GATE_NOTE.exec(text);
    if (match) return { metric: match[1], dir: match[2] === '<' ? 'down' : 'up', threshold: Number(match[3]) };
    const staff = /^store sale < ([\d.]+)%$/.exec(text);
    return staff ? { metric: 'store_sale_80', dir: 'down', threshold: Number(staff[1]) } : null;
};

/* Only an exact match counts. The server lists a scenario only for a
   condition NOT met today (one per measure and threshold), so a met up note
   never has one of its own; any up scenario on the same measure is a
   different, higher threshold, and a second down threshold on the same
   measure is its own scenario too. Borrowing either would print another
   condition's money under this note, so no match → nothing extra. */
export const payoutGateScenarioFor = (note, headKey, whatIf) => {
    const gate = noteGate(note);
    if (!gate || gate.dir === 'up') return null;
    return list(whatIf?.gates).find((scenario) => scenario.metric === gate.metric && scenario.dir === gate.dir
        && Number(scenario.threshold_pct) === gate.threshold
        && (gate.metric !== 'store_category_sale' || scenario.category == null || scenario.category === HEAD_CATEGORY[headKey])) || null;
};

/** The line under a head's gate note, for THAT head:
 *    'If store sale had reached 80%: ₹1,358 → ₹1,629 on today's figures · MMK needs ₹45,00,000 more'
 *  It reads the head's whole amount, as the card above it does: today's
 *  total, and that total moved by every change of this head (its slab pay,
 *  a tag bonus that switches on, a cut; a Kitty head paid by cycle, each
 *  cycle's change). A head the condition does not move reads 'stays' its
 *  amount. null when the note has no scenario (or the row has no what-if). */
export const payoutGateIfMetLine = (note, headKey, head, whatIf) => {
    const scenario = payoutGateScenarioFor(note, headKey, whatIf);
    if (!scenario) return null;
    const changes = list(scenario.changes).filter((change) => change.head === headKey);
    const own = changes.find((change) => change.period_no == null);
    let effect;
    if (changes.length && known(head?.total)) {
        const from = Number(head.total);
        effect = `${signedRs(from)} → ${signedRs(r2(from + changes.reduce((total, change) => total + changeDelta(change), 0)))}`;
    } else if (own) effect = `${signedRs(own.from)} → ${signedRs(own.to)}`;
    else if (changes.length) {
        const from = changes.reduce((total, change) => total + (Number(change.from) || 0), 0);
        effect = `${signedRs(from)} → ${signedRs(r2(from + changes.reduce((total, change) => total + changeDelta(change), 0)))}`;
    } else effect = `stays ${signedRs(head?.total)}`;
    /* On today's figures, so the "needs ₹X more" after it is not read as
       the amount that gives this pay (see resultText). */
    if (changes.length) effect += ON_TODAY;
    const needs = payoutGateNeeds(scenario);
    return `${payoutGateCondition(scenario)}: ${effect}${needs ? ` · ${needs}` : ''}`;
};

/** One scoring tier: the score it needs, its payout %, the incentive at it
 *  on today's base, and whether it is today's. */
export const payoutScoreTierText = (tier) => ({
    needs: tier?.up_to_pct == null ? `score ${Number(tier?.from_pct)}% or more` : `score ${Number(tier?.from_pct)}%–${Number(tier?.up_to_pct)}%`,
    rate: `${Number(tier?.payout_pct)}%`,
    total: signedRs(tier?.total),
    now: tier?.now ? 'today' : '',
});

/** The scoring line above the tiers: 'Score 76.5% today · payout 90% of ₹23,500'. */
export const payoutScoreLadderText = (score) => `Score ${scorePct(score?.score_pct, true)} today · payout ${scorePct(score?.payout_pct, true)} of ${signedRs(score?.base)}`
    + `${score?.negative ? ' · a negative incentive is kept in full at every score' : ''}`;

/* ─── the Details lines of one person ────────────────────────────────── */

const NO_BREAK_SPACE = new RegExp(String.fromCharCode(160), 'g');
/* A line as the file writes it: the panel's words with plain spaces (the
   panel keeps some groups on one line with no-break spaces, which a search
   typed in a spreadsheet would not find), and no lone " · " in front (a head
   with only a special pay starts its line with one on the panel). */
const fileWords = (text) => String(text ?? '').replace(NO_BREAK_SPACE, ' ').replace(/^ · /, '');

/** Every line of a person's opened row, in the panel's order and in its
 *  words, for the Details sheet: { head, line, detail, target, achieved,
 *  ach, net, rate, amount }. Numbers are numbers, null when not applicable
 *  or unknown (never 0 for unknown). The ladder and the "If conditions met"
 *  card have sheets of their own; the "If … had reached" line under a gate
 *  note is here, as on the panel. */
export const payoutDetailLines = (row, { headDefs = [] } = {}) => {
    const lines = [];
    const add = (head, line, detail, figures = {}) => lines.push({ head, line, detail: fileWords(detail), target: null, achieved: null, ach: null, net: null, rate: null, amount: null, ...figures });
    const worked = payoutShowroomsWorkedText(row);
    if (worked) add('Showrooms', worked.title, worked.text);
    const whatIf = row?.what_if || null;
    for (const def of headDefs) {
        const h = row?.heads?.[def.key];
        if (!h) continue;
        const label = def.label;
        if (def.key === 'kitty_bill') {
            add(label, 'Pay', payoutBillSummary(h), { amount: num(h.total) });
            const listed = Array.isArray(h.list) ? h.list : [];
            if (listed.length) {
                const bills = payoutBillList(h, rs);
                bills.rows.forEach((bill, index) => add(label, bill.id, bill.detail, { amount: num(listed[index]?.amount) }));
                if (bills.more > 0) add(label, 'More bills', `+ ${bills.more} more bill${bills.more === 1 ? '' : 's'}`);
            }
            continue;
        }
        const share = h.basis === 'showroom_share';
        const carry = payoutKittyCarries(h);
        const badges = [h.slab_down ? `−${h.slab_down} slab` : null, h.slab_up ? `+${h.slab_up} slab` : null].filter(Boolean);
        add(label, ['Pay', ...badges].join(' · '), payoutHeadSubText(h, label, row?.showrooms), {
            target: share ? null : num(h.target),
            achieved: num(h.actual),
            ach: share ? num(h.share_pct) : num(h.achievement_pct),
            net: num(h.net_value),
            rate: num(h.slab_rate),
            amount: num(h.total),
        });
        for (const note of (Array.isArray(h.gates) ? h.gates : [])) {
            add(label, 'Condition', payoutGateLine(note, row?.showrooms));
            const ifMet = payoutGateIfMetLine(note, def.key, h, whatIf);
            if (ifMet) add(label, 'If met', ifMet);
        }
        (Array.isArray(h.periods) ? h.periods : []).forEach((p, index) => {
            const window = `P${p.no} · ${payoutWindowLabel(p.from, p.to)}`;
            if (carry) {
                const ahead = p.not_started === true;
                add(label, window, payoutCarryWindowText(p, h.periods[index + 1]?.no ?? null, rs), {
                    target: num(p.target),
                    achieved: ahead ? null : num(p.actual),
                    ach: ahead ? null : num(p.achievement_pct),
                    net: ahead ? null : num(p.net_value),
                    rate: ahead ? null : num(p.slab_rate),
                    amount: ahead ? null : num(p.total),
                });
                return;
            }
            add(label, window, payoutPeriodText(p), {
                target: num(p.target), achieved: num(p.actual), ach: num(p.achievement_pct), net: num(p.net_value), rate: num(p.slab_rate), amount: num(p.total),
            });
        });
        if (h.periods_stale) add(label, 'Note', PAYOUT_STALE_NOTE);
        if (h.reconcile) add(label, 'Note', payoutReconcileNote(h.reconcile));
    }
    const params = row?.scoring?.params || [];
    if (params.length > 0) {
        const rateApplied = row.scoring.payout_rate_applied !== false;
        add('Scoring', 'Scoring result', `${scorePct(row.scoring.total_score_pct, true)} · Weighted score across ${params.length} active parameters`, { ach: num(row.scoring.total_score_pct) });
        add('Scoring', 'Payout rate', `${scorePct(row.scoring.payout_pct, true)} · ${rateApplied ? 'Applied to base incentive' : 'Not applied to a negative incentive'}`);
        add('Scoring', 'Final incentive', `${rs(row.total)} · ${row.base_incentive == null ? 'Scored monthly payout'
            : rateApplied ? `${rs(row.base_incentive)} × ${scorePct(row.scoring.payout_pct, true)}` : `${rs(row.base_incentive)} kept in full`}`, { amount: num(row.total) });
        const groups = [['Rate-based', params.filter((param) => Number(param.section) === 1)], ['Count-based', params.filter((param) => Number(param.section) === 2)]];
        for (const [group, items] of groups) {
            for (const param of items) {
                const calculated = scoringMetricDetail(param);
                const shown = param.manual_score ? `Manual number · calculated ${scoreNumber(param.auto_score)}` : calculated.display;
                add('Scoring', scoringParamLabel(param),
                    `${group} · ${shown} · ${scorePct(param.ach_pct)} ${scoringState(param.ach_pct).label} · weight ${scoreNumber(param.weightage)} · score ${scoreNumber(param.score)}`,
                    { ach: num(param.ach_pct) });
            }
        }
    } else {
        const unavailable = payoutScoringUnavailableText(row);
        add('Scoring', unavailable.title, unavailable.text);
    }
    const face = payoutRowFace(row);
    add('Total', 'Total', `Actual ${face.actual} · Final ${face.final}${face.note ? ` · ${face.note}` : ''}`, { amount: num(row?.total) });
    return lines;
};

/* ─── the workbook ────────────────────────────────────────────────────── */

export const PAYOUT_WORKBOOK_SHEET_NAMES = ['Report info', 'Payout', 'Details', 'Slab ladder', 'If conditions met'];

/* The CSV's report block as Field / Value, in the CSV's order (toReportMeta):
   the same meta, the same words, the '# ' left off. */
const metaValue = (value) => (Array.isArray(value) ? value.filter((item) => item !== null && item !== undefined && item !== '').join('; ') : value);
const metaEntries = (entries) => {
    if (!entries) return [];
    const pairs = Array.isArray(entries) ? entries.map((item) => (Array.isArray(item) ? item : [item?.label, item?.value])) : Object.entries(entries);
    return pairs.map(([label, value]) => [label, metaValue(value)])
        .filter(([label, value]) => label && value !== null && value !== undefined && value !== '');
};
export const payoutReportInfoRows = (meta = {}, rowCount = 0) => {
    const rows = [];
    const add = (key, value) => {
        const shown = metaValue(value);
        if (shown === null || shown === undefined || shown === '') return;
        rows.push([key, typeof shown === 'number' ? String(shown) : shown]);
    };
    add('Report', meta.report || 'Export');
    add('Scope', meta.scope);
    const filters = metaEntries(meta.filters);
    if (filters.length) filters.forEach(([label, value]) => add(`Filter: ${label}`, value));
    else add('Filters', 'None');
    add('Date basis', meta.dateBasis);
    add('Timezone', meta.timezone || REPORT_TIME_ZONE);
    add('Generated at', istTimestamp(meta.generatedAt ?? new Date()));
    if (meta.asOf !== null && meta.asOf !== undefined && meta.asOf !== '') {
        add('As of', meta.asOf instanceof Date || /^\d{4}-\d{2}-\d{2}T/u.test(String(meta.asOf))
            ? istTimestamp(meta.asOf) || String(meta.asOf) : meta.asOf);
    }
    add('Coverage', meta.coverage ?? 'Not reported for this export');
    metaEntries(meta.notes).forEach(([label, value]) => add(label, value));
    add('Rows', String(rowCount));
    add('Sheets', PAYOUT_WORKBOOK_SHEET_NAMES.filter((name) => name !== 'Report info').join(' · '));
    return rows;
};

/* "2026-10-22" → "22 Oct 2026". */
const dayText = (ymd) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd ?? ''));
    return match ? `${Number(match[3])} ${MONTH_SHORT[Number(match[2]) - 1]} ${match[1]}` : String(ymd ?? '');
};

/** Why the what-if sheets hold nothing, in plain words; null when a row has
 *  a what-if. A finalized month is a snapshot, and the what-if is worked out
 *  on live figures only. Only an admin has "View live" on the page
 *  (`canViewLive`), so only the admin's file sends them there; everyone else
 *  is told the month is finalized, never pointed at a button they lack. */
export const payoutWhatIfMissingText = ({ rows = [], finalized = false, canViewLive = false } = {}) => {
    if (rows.some((row) => row?.what_if)) return null;
    if (finalized) {
        return canViewLive ? 'Worked out on live figures only: use View live on the page.'
            : 'Worked out on live figures only, and this month is finalized.';
    }
    if (rows.some((row) => row?.scoring_unavailable || row?.scoring?.unavailable)) {
        return 'The scorecard could not be read, so nothing is worked out for this month. Refresh to try again.';
    }
    return 'Not worked out for this payout. Refresh to try again.';
};
const NOT_CHECKED = 'Not worked out for this person: the figures could not be re-checked to the paisa.';

const textCell = (value) => (value === null || value === undefined || value === '' ? null : String(value));
const W_CODE = 12, W_NAME = 24, W_ROOM = 10;

/** The five sheets of "Download Excel", for buildXlsx, from exactly what the
 *  page has: the payout rows on screen, the tab's heads (`headDefs`, for
 *  Details and the ladders), the heads the CSV uses (`csvHeadDefs`: the page
 *  drops Kitty on bill in a month without the rule), the CSV's report meta,
 *  whether the month on screen is a finalized snapshot, and whether this
 *  viewer has "View live" (an admin: `canViewLive`), for the words saying why
 *  a finalized month's what-if sheets are empty. */
export const payoutWorkbookSheets = ({
    rows = [], headDefs = [], csvHeadDefs = headDefs, meta = {}, tabLabel = '', unit = '', isRso = true, finalized = false, canViewLive = false,
} = {}) => {
    const people = Array.isArray(rows) ? rows : [];
    const headLabels = Object.fromEntries(headDefs.map((head) => [head.key, head.label]));
    const { columns: payoutColumns } = payoutReportColumns({ rows: people, headDefs: csvHeadDefs });
    /* Emp code, name and showroom exactly as the CSV writes them. */
    const showroomOf = (row) => payoutColumns[2].format(row.branch_code, row);
    const who = (row) => [textCell(row.emp_code), textCell(row.name), textCell(showroomOf(row))];
    const whoColumns = () => [
        { header: 'Emp Code', type: 'text', width: W_CODE }, { header: 'Name', type: 'text', width: W_NAME }, { header: 'Showroom', type: 'text', width: W_ROOM },
    ];

    /* Payout: the CSV's columns and values, cell for cell. */
    const payoutCell = (column, row) => {
        const raw = column.key.split('.').reduce((value, key) => (value == null ? value : value[key]), row);
        const value = column.format ? column.format(raw, row) : raw;
        if (value === null || value === undefined || value === '') return null;
        if (column.type === 'text') return String(value);
        return typeof value === 'number' ? value : (known(value) ? Number(value) : String(value));
    };
    const payout = {
        name: 'Payout',
        columns: payoutColumns.map((column) => ({ header: column.label, type: column.type || 'number' })),
        rows: people.map((row) => payoutColumns.map((column) => payoutCell(column, row))),
    };

    const details = {
        name: 'Details',
        columns: [
            ...whoColumns(),
            { header: 'Head', type: 'text', width: 16 }, { header: 'Line', type: 'text', width: 28 }, { header: 'Detail', type: 'text', wrap: true, width: 70 },
            { header: 'Target (₹)', type: 'money' }, { header: 'Achieved (₹)', type: 'money' }, { header: 'Ach %', type: 'pct' },
            { header: 'Net (₹)', type: 'money' }, { header: 'Slab rate', type: 'number' }, { header: 'Amount (₹)', type: 'money' },
        ],
        rows: [],
    };
    people.forEach((row, index) => {
        if (index > 0) details.rows.push([]);
        for (const line of payoutDetailLines(row, { headDefs })) {
            details.rows.push([...who(row), line.head, line.line, line.detail, line.target, line.achieved, line.ach, line.net, line.rate, line.amount]);
        }
    });

    const why = payoutWhatIfMissingText({ rows: people, finalized, canViewLive });
    const first = people.find((row) => row?.what_if)?.what_if;
    const top = first
        ? [[PAYOUT_WHAT_IF_NOTE], [`As of ${dayText(first.as_of)}${first.running ? ' (the month is still running)' : ''}`]]
        : undefined;

    const ladder = {
        name: 'Slab ladder',
        columns: [
            ...whoColumns(),
            { header: 'Head', type: 'text', width: 16 }, { header: 'Cycle', type: 'text', width: 16 }, { header: 'Slab', type: 'text', width: 8 },
            { header: 'Needs', type: 'text', wrap: true, width: 26 }, { header: 'Rate', type: 'text', width: 10 },
            { header: 'Today\'s value (₹)', type: 'money' }, { header: 'At this rate (₹)', type: 'money' }, { header: 'Today', type: 'text', width: 22 },
            { header: 'If reached: pays (₹)', type: 'money' }, { header: 'If reached: incentive (₹)', type: 'money' },
            { header: 'If reached, all conditions met: pays (₹)', type: 'money' }, { header: 'If reached, all conditions met: incentive (₹)', type: 'money' },
            { header: '₹ to add', type: 'money' }, { header: 'Then pays (₹)', type: 'money' }, { header: 'Incentive then (₹)', type: 'money' },
        ],
        rows: [],
        ...(top ? { top } : {}),
    };
    const ifMet = {
        name: 'If conditions met',
        columns: [
            ...whoColumns(),
            { header: 'Condition', type: 'text', wrap: true, width: 44 }, { header: 'Now', type: 'text', width: 10 }, { header: 'Needs (₹ to add)', type: 'money' },
            { header: 'Change', type: 'text', wrap: true, width: 60 }, { header: 'Incentive now (₹)', type: 'money' },
            { header: 'Incentive then (₹)', type: 'money' }, { header: 'Gain (₹)', type: 'money' },
        ],
        rows: [],
        ...(top ? { top } : {}),
    };

    const gainOf = (entry) => {
        const from = num(entry?.total_from), to = num(entry?.total_to);
        return known(entry?.gain) ? Number(entry.gain) : from != null && to != null ? r2(to - from) : null;
    };

    if (why) {
        ladder.rows.push([why]);
        ifMet.rows.push([why]);
    } else {
        for (const row of people) {
            const whatIf = row?.what_if;
            if (!whatIf) {
                ladder.rows.push([...who(row), NOT_CHECKED]);
                ifMet.rows.push([...who(row), NOT_CHECKED]);
                continue;
            }
            const heads = list(whatIf.heads);
            for (const head of heads) {
                const label = headLabels[head.head] || String(head.head ?? '').replace(/_/g, ' ');
                for (const part of list(head.parts)) {
                    const ahead = part.period?.not_started === true;
                    for (const slab of list(part.slabs)) {
                        const text = payoutLadderRowText(head, part, slab);
                        const today = ahead ? 'not started' : part.negative ? [text.status, 'below zero: no slab pays'].filter(Boolean).join(' · ') : text.status;
                        const live = (value) => (ahead ? null : num(value));
                        ladder.rows.push([...who(row), label, payoutPartLabel(part) || null, text.slab, text.needs, text.rate,
                            ahead ? null : num(part.value), ahead || part.negative ? null : num(slab.pay_on_value), today || null,
                            live(slab.pay_if_reached), live(slab.total_if_reached), live(slab.pay_if_reached_all_met), live(slab.total_if_reached_all_met),
                            live(slab.more), live(slab.pays_after), live(slab.total_after)]);
                    }
                }
            }
            if (whatIf.score) {
                list(whatIf.score.tiers).forEach((tier, index) => {
                    const text = payoutScoreTierText(tier);
                    /* The tier's incentive is what its payout % makes of today's base:
                       "at this rate", and the incentive were that tier reached. */
                    ladder.rows.push([...who(row), 'Scoring payout', null, `Tier ${index + 1}`, text.needs, text.rate,
                        num(whatIf.score.base), num(tier.total), text.now || null, null, num(tier.total), null, null, null, null, null]);
                });
            }
            for (const scenario of list(whatIf.gates)) {
                const text = payoutGateScenarioText(scenario, { headLabels, heads });
                ifMet.rows.push([...who(row), payoutGateCondition(scenario), known(scenario.now_pct) ? `${Number(scenario.now_pct)}%` : null,
                    num(scenario.more), text.effect, num(scenario.total_from), num(scenario.total_to), gainOf(scenario)]);
            }
            for (const combined of list(whatIf.combined)) {
                const text = payoutCombinedText(combined, { headLabels, heads });
                ifMet.rows.push([...who(row), text.what, null, null, text.effect, num(combined.total_from), num(combined.total_to), gainOf(combined)]);
            }
        }
        if (!ladder.rows.length) ladder.rows.push([`No slab-based head on this ${tabLabel ? `${tabLabel} ` : ''}payout.`]);
        if (!ifMet.rows.length) ifMet.rows.push([`No condition works against any ${unit || (isRso ? 'RSO' : 'person')} today.`]);
    }

    return [
        { name: 'Report info', columns: [{ header: 'Field', type: 'text', width: 30 }, { header: 'Value', type: 'text', wrap: true, width: 100 }], rows: payoutReportInfoRows(meta, people.length) },
        payout,
        details,
        ladder,
        ifMet,
    ];
};
