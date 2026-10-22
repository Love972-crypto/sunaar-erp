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

   Owner 22-Oct-2026, 13:05–13:37 IST (round 2): "ek 10th class ka bacha
   bhi samjh jaye esa bnao", in Simple English, "on the current
   opportunity". So, while the month is running only, every slab-based head
   shows its value today, the slab it gets now (and why, when a condition
   moved it), one small table of what each slab pays on that value with
   "← you get this now", "← if store sale reaches 80%" and "(top slab)", and
   the next slab in one line; a Kitty month with cycles shows only the
   running cycle's table (what adding Kitty does), a cycle that is over is
   left as it is; and one box "What you could get" lists the incentive now,
   each condition met, all of them, every head at its top slab and each
   higher scoring tier. Special tags and Kitty on bill get no ladder: they
   are shown as they are.

   The what-if figures are worked out on the server (row.what_if): only the
   server has the ladders and gates of the month's plan. Every viewer of a
   row is sent that row's what-if (the rows are already scoped: an RSO login
   gets its own row only); the plan screen itself stays admin-only. This
   module only WORDS them; it never computes a payout figure. Nothing here
   assumes a count: any number of heads, slabs, Kitty cycles, conditions and
   scoring tiers is worded as it arrives, so a plan edited tomorrow reads
   right with no code change. The page and the Excel both word a row from
   here (the gate notes, the window labels, a head's line, a cycle's line,
   the scoring words, each head's slab table and the "What you could get"
   lines), so the screen and the file cannot drift.

   Pure: no DOM and no JSX, so node tests import it. */

const known = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
/* The page's own rupee format: whole rupees, Indian grouping, "—" unknown. */
const rs = payoutRs;
const num = (value) => (known(value) ? Number(value) : null);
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

/* ─── what-if: "what you could get" (owner 22-Oct-2026, round 2) ─────── */

/* Owner 22-Oct-2026, 13:05 IST: "EXCEL WALI REPORT OR UI SAMJHNA BHUT HE
   MUSHKIL HO EK 10TH CLASS KA BACHA BHI SAMJH JAYE ESA BNAO". 13:15: Simple
   English, on the Diamond design (the sale, "You get 0.25% now", one small
   table of the slabs on this sale with "← you get this now", "← if store
   sale reaches 80%" and "(top slab)", the next slab in one line, and one box
   "What you could get" under the heads). 13:35: Kitty in one table, "but agar
   cycle nikl gya to usko mt cherdo" (a cycle that is over is not touched);
   13:37: "curnet opporchunaty ke base pr" (on the current opportunity).
   So the what-if shows only while the month is running (IST); only the
   RUNNING Kitty cycle gets a table, a cycle that is over gets one line, a
   cycle not started yet one line. One exception, on purpose (money truth): a
   month-level condition (collection 75%, store sale 80% …) is still a current
   opportunity, and today's payout rule applies it to every cycle of the
   month, the finished ones too, so its line keeps the engine's figure and
   says so in one plain sentence ("P1 and P2 also go up: collection is
   checked on the whole month."). Never a figure the payout would not pay.
   Round 1's "If reached" columns, "pays ₹X at Slab Y" and long notes are
   gone; one short note stays (PAYOUT_WHAT_IF_NOTE). */

/** The one note under "What you could get" and on top of those sheets. */
export const PAYOUT_WHAT_IF_NOTE = 'Figures use today\'s sales. Special tags and Kitty on bill are paid as shown.';
/** Why a month over has no what-if (the Excel says it; the page shows none). */
export const PAYOUT_MONTH_OVER_TEXT = 'This month is over, so there is nothing more to reach.';

/** The row's what-if while its month is running on the server's IST date,
 *  else null. The server now sends it only then; this still guards. */
export const payoutLiveWhatIf = (row) => (row?.what_if && row.what_if.running === true ? row.what_if : null);

/* Half away from zero, as the page's ₹ format (Intl) rounds, so a figure in
   the file reads what the screen reads. */
const whole = (value) => (known(value) ? Math.sign(Number(value)) * Math.round(Math.abs(Number(value))) : null);

/* "P1", "P1 and P2", "P1, P2 and P3". */
const namesText = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/* A slab's rate as its ladder writes it: 0.3% or a flat ₹2,000. */
const rateText = (rate, rateType) => (!known(rate) ? 'no slab' : rateType === 'flat' ? rs(rate) : `${Number(rate)}%`);

const CATEGORY_LABEL = { diamond: 'Diamond', antique: 'Antique' };
const HEAD_CATEGORY = { diamond: 'diamond', antique: 'antique' };
/* A condition in the owner's short words: "store sale", "collection",
   "showroom Kitty", "store Diamond sale". A metric this page does not know
   reads its slug in words, so a condition added tomorrow still reads. */
const CONDITION_WORDS = {
    store_total_sale: 'store sale',
    store_sale_80: 'store sale',
    collection: 'collection',
    kitty_vs_store_kitty: 'showroom Kitty',
};
const conditionWords = (metric, category) => (metric === 'store_category_sale'
    ? `store ${CATEGORY_LABEL[category] || 'category'} sale`
    : CONDITION_WORDS[metric] || String(metric ?? 'the condition').replace(/_/g, ' '));

/** 'If store sale reaches 80%' / 'If collection reaches 75%' / 'If showroom
 *  Kitty reaches 110%' (an up-condition reads the same: its gain says it). */
export const payoutGateLabel = (scenario) => `If ${conditionWords(scenario?.metric, scenario?.category)} reaches ${Number(scenario?.threshold_pct)}%`;

/* What the showroom (or the person) must add to meet a condition, while the
   month runs: 'MMK needs ₹99,55,570 more sale.' / 'You need ₹75,000 more
   collection.' / 'QA1 needs ₹25,000 more Kitty.'; '' otherwise. */
const MORE_WORDS = { store_total_sale: ' sale', store_sale_80: ' sale', kitty_vs_store_kitty: ' Kitty' };
export const payoutGateNeedsText = (scenario) => {
    if (!known(scenario?.more)) return '';
    if (scenario.metric === 'collection') return `You need ${rs(scenario.more)} more collection.`;
    const what = scenario.metric === 'store_category_sale' ? ` ${CATEGORY_LABEL[scenario.category] || 'category'} sale` : MORE_WORDS[scenario.metric] || '';
    const showrooms = list(scenario.showrooms);
    return `${showrooms.length ? showrooms.join(' + ') : 'The showroom'} needs ${rs(scenario.more)} more${what}.`;
};

/** "P1 · 1–10 Oct" for a Kitty cycle part; '' for a head's single part. */
export const payoutPartLabel = (part) => (part?.period ? `P${part.period.no} · ${payoutWindowLabel(part.period.from, part.period.to)}` : '');

/* "starts 21 Oct" for a cycle not started yet. */
const startsText = (from) => {
    const match = /^\d{4}-(\d{2})-(\d{2})/.exec(String(from ?? ''));
    return match ? `starts ${Number(match[2])} ${MONTH_SHORT[Number(match[1]) - 1]}` : 'has not started yet';
};

/* A Kitty cycle on the what-if's date: 'running', 'over' or 'ahead' (not
   started). The server's flags decide; a cycle with neither flag is ahead
   when it starts after that date, else over. */
const cycleState = (period, asOf) => {
    if (!period) return null;
    if (period.not_started === true) return 'ahead';
    if (period.running === true) return 'running';
    return asOf && String(period.from ?? '') > String(asOf) ? 'ahead' : 'over';
};

/* The cycles of a what-if that are over, as "head:no". */
const overCycles = (whatIf) => new Set(list(whatIf?.heads).flatMap((ladder) => list(ladder.parts)
    .filter((part) => cycleState(part.period, whatIf?.as_of) === 'over')
    .map((part) => `${ladder.head}:${Number(part.period.no)}`)));

/* "P1 and P2 also go up: collection is checked on the whole month." when a
   condition re-prices a cycle that is over (today's rule: a month-level
   condition moves every cycle of the month); '' otherwise. */
const overCyclesText = (scenario, whatIf) => {
    const over = overCycles(whatIf);
    const nos = [...new Set(list(scenario?.changes)
        .filter((change) => change?.period_no != null && over.has(`${change.head}:${Number(change.period_no)}`) && Number(change.to) > Number(change.from))
        .map((change) => Number(change.period_no)))].sort((a, b) => a - b);
    if (!nos.length) return '';
    return `${namesText(nos.map((no) => `P${no}`))} also ${nos.length === 1 ? 'goes' : 'go'} up: ${conditionWords(scenario.metric, scenario.category)} is checked on the whole month.`;
};

/* The head's value line, the amount column's name and the next slab's words,
   by what the rate is applied to (value_kind). */
const VALUE_LINE = {
    own_sale: ({ label }) => `Your ${label} sale`,
    kitty_net: () => 'Your Kitty net',
    kitty_final: () => 'Your Kitty Final Value',
    collection: () => 'Your collection',
    store_sale: ({ showroom }) => `${showroom} sale`,
    store_category_sale: ({ showroom, label }) => `${showroom} ${label} sale`,
    store_kitty_net: ({ showroom }) => `${showroom} Kitty net`,
};
const AMOUNT_HEADER = {
    own_sale: 'On this sale',
    kitty_net: 'On this Kitty',
    kitty_final: 'On this Kitty',
    collection: 'On this collection',
    store_sale: 'On the store\'s sale',
    store_category_sale: 'On the store\'s sale',
    store_kitty_net: 'On the store\'s Kitty',
};
const nextWords = (kind, { label, showroom }, amount) => {
    switch (kind) {
    case 'own_sale': return `sell ${amount} more ${label}`;
    case 'kitty_net':
    case 'kitty_final': return `add ${amount} more Kitty`;
    case 'collection': return `collect ${amount} more`;
    case 'store_sale': return `${showroom} sells ${amount} more`;
    case 'store_category_sale': return `${showroom} sells ${amount} more ${label}`;
    case 'store_kitty_net': return `${showroom} adds ${amount} more Kitty`;
    default: return `add ${amount} more`;
    }
};

/* The slab this head (or this Kitty cycle) would be paid at if its
   condition were met: one condition moving it → that condition's words;
   two or more → the slab with every condition met. null when none moves it. */
const conditionMark = (whatIf, headKey, periodNo) => {
    const same = (change) => change?.head === headKey
        && (periodNo == null ? change.period_no == null : Number(change.period_no) === Number(periodNo));
    const moving = list(whatIf?.gates)
        .map((scenario) => ({ scenario, change: list(scenario.changes).find(same) }))
        .filter((item) => item.change && known(item.change.slab_to));
    if (moving.length === 1) {
        const { scenario, change } = moving[0];
        return { slab: Number(change.slab_to), words: `if ${conditionWords(scenario.metric, scenario.category)} reaches ${Number(scenario.threshold_pct)}%` };
    }
    if (moving.length > 1) {
        const change = list(list(whatIf?.combined).find((entry) => entry?.key === 'all_conditions')?.changes).find(same);
        if (change && known(change.slab_to)) return { slab: Number(change.slab_to), words: 'if all conditions are met' };
    }
    return null;
};

/* A head's condition note → { metric, dir, threshold }. The note is the
   engine's own string ("store_total_sale < 80%", "collection ≥ 100% ↑1"; a
   staff head's "store sale < 80%"); null for a note it cannot read. */
const noteGate = (note) => {
    const text = String(note || '').trim();
    const match = GATE_NOTE.exec(text);
    if (match) return { metric: match[1], dir: match[2] === '<' ? 'down' : 'up', threshold: Number(match[3]) };
    const staff = /^store sale < ([\d.]+)%$/.exec(text);
    return staff ? { metric: 'store_sale_80', dir: 'down', threshold: Number(staff[1]) } : null;
};

const slabsWord = (n) => `${n} slab${n === 1 ? '' : 's'}`;
/* Why a head is paid a slab lower (or higher) than the slab it reached, from
   its own condition notes: "store sale below 80%" ('is' → "store sale is
   below 80%", for a sentence of its own); a note it cannot read names "a
   condition". */
const causeWords = (notes, headKey, dir, { is = false } = {}) => namesText(list(notes).map(noteGate).filter((gate) => gate && gate.dir === dir)
    .map((gate) => `${conditionWords(gate.metric, HEAD_CATEGORY[headKey])} ${dir === 'down' ? `${is ? 'is ' : ''}below` : 'reached'} ${gate.threshold}%`))
    || (dir === 'down' ? 'a condition not met' : 'a condition met');

/* "(store sale below 80%, so 1 slab down)" from the head's own condition
   notes and the shift the engine applied; '' when no slab moved. */
const shiftReason = (ladder, part, notes, headKey) => {
    const down = Number(ladder?.shift?.down) || 0, up = Number(ladder?.shift?.up) || 0;
    if (!down && !up) return '';
    const reached = num(part?.reached), paid = num(part?.paid);
    const moved = reached != null && paid != null ? paid - reached : null;
    const bits = [];
    if (down > 0) {
        const n = up > 0 || moved == null ? down : -moved;
        if (n > 0) bits.push(`${causeWords(notes, headKey, 'down')}, so ${slabsWord(n)} down`);
    }
    if (up > 0) {
        const n = down > 0 || moved == null ? up : moved;
        if (n > 0) bits.push(`${causeWords(notes, headKey, 'up')}, so ${slabsWord(n)} up`);
    }
    return bits.join('; ');
};

/* The slab whose rate gives `pays_after` on today's value plus `more`: the
   slab the part is really paid at after adding. Today's conditions still
   apply then, so it can be a slab below the one the extra reaches (review
   22-Oct-2026: "Next slab: sell ₹23,52,475 more Diamond → Diamond pays
   ₹8,686" is 0.3% on ₹28,95,492, not the 0.35% of the slab reached, while
   store sale stays below 80%). Read from the server's own figures, never
   assumed: null when no slab's rate gives that pay (a cut, a carry rule, a
   rounding the page cannot see), and then no words are added. */
const slabPaidAfter = (part, slab, slabs) => {
    if (!known(slab?.more) || !known(slab?.pays_after) || !known(part?.value) || part?.negative) return null;
    const after = Number(part.value) + Number(slab.more);
    const target = Number(slab.pays_after);
    const pays = (item) => (item.rate_type === 'flat' ? Number(item.rate) : after * Number(item.rate) / 100);
    const matches = slabs.filter((item) => known(item.rate) && Math.abs(pays(item) - target) <= 0.011);
    if (matches.some((item) => Number(item.no) === Number(slab.no))) return slab;
    return matches.length === 1 ? matches[0] : null;
};

/* One row per slab, as many as the plan has, ascending: the rate, what it
   pays on today's value, one marker (the slab paid today, else the slab a
   condition would move it to) and "(top slab)" on the last; the ₹ to add
   to reach it and what it then pays, while running, and, when today's
   conditions keep that pay a slab lower (or higher) than the slab reached,
   the slab it is paid at and why (`moved`). */
const PAID_WORDS = 'you get this now';
const slabRows = (part, ctx, periodNo) => {
    const slabs = list(part?.slabs);
    const paid = num(part?.paid);
    const mark = conditionMark(ctx.whatIf, ctx.headKey, periodNo);
    return slabs.map((slab, index) => {
        const no = Number(slab.no);
        const words = paid != null && no === paid ? PAID_WORDS : mark && no === mark.slab ? mark.words : '';
        const top = index === slabs.length - 1;
        const amountValue = part?.negative || part?.period?.not_started ? null : num(slab.pay_on_value);
        const addValue = num(slab.more), thenValue = num(slab.pays_after);
        const after = thenValue == null ? null : slabPaidAfter(part, slab, slabs);
        const moved = after && Number(after.no) !== no ? (() => {
            const dir = Number(after.no) < no ? 'down' : 'up';
            const n = Math.abs(no - Number(after.no));
            return {
                no: Number(after.no),
                dir,
                n,
                /* " at 0.3%"; a flat slab's pay is its rate, so nothing. */
                at: after.rate_type === 'flat' ? '' : ` at ${rateText(after.rate, after.rate_type)}`,
                reason: `${causeWords(ctx.notes, ctx.headKey, dir)}, so ${slabsWord(n)} ${dir}`,
                cause: causeWords(ctx.notes, ctx.headKey, dir, { is: true }),
            };
        })() : null;
        const markNote = words ? `${words[0].toUpperCase()}${words.slice(1)}${top ? ' (top slab)' : ''}` : top ? 'Top slab' : '';
        return {
            key: String(slab.no ?? index),
            no,
            rate: rateText(slab.rate, slab.rate_type),
            amountValue,
            amount: amountValue == null ? '—' : signedRs(amountValue),
            marker: words ? `← ${words}${top ? ' (top slab)' : ''}` : top ? '(top slab)' : '',
            /* The sheet's Note: the marker without the arrow, and, when the
               pay after adding is at another slab, which one and why. */
            note: [markNote, moved ? `Then pays${moved.at} (${moved.reason})` : ''].filter(Boolean).join(' · '),
            paid: words === PAID_WORDS,
            top,
            addValue,
            add: addValue == null ? '' : rs(addValue),
            thenValue,
            then: thenValue == null ? '' : signedRs(thenValue),
            moved,
        };
    });
};

/* A month-level head (Diamond, Antique, Collection, a one-cycle Kitty; staff:
   Sale, Diamond, Antique, Kitty). */
const monthView = (ladder, part, ctx) => {
    const kind = ladder.value_kind;
    const valueName = VALUE_LINE[kind] ? VALUE_LINE[kind](ctx) : `${ctx.label} value`;
    const valueLine = `${valueName}: ${known(part.value) ? signedRs(part.value) : 'not reported'}`;
    const slabs = list(part.slabs);
    const paidNo = num(part.paid);
    const paidSlab = paidNo == null ? null : slabs.find((slab) => Number(slab.no) === paidNo);
    let nowLine;
    if (part.negative) nowLine = 'Below zero, so no slab pays now';
    else if (!paidSlab) nowLine = 'You get no slab yet';
    else {
        const reason = shiftReason(ladder, part, ctx.notes, ctx.headKey);
        nowLine = `You get ${rateText(paidSlab.rate, paidSlab.rate_type)} now${reason ? ` (${reason})` : ''}`;
    }
    /* The lowest slab above today's paid one that adding brings within
       reach and that pays more than today. When today's conditions keep
       that pay a slab lower, the line names the rate it is paid at and why,
       in the "You get … now" words (review 22-Oct-2026: "→ Diamond pays
       ₹8,686" alone read as the 0.35% slab's pay; it is 0.3%). */
    const rows = slabRows(part, ctx, null);
    const paidAt = paidSlab ? slabs.indexOf(paidSlab) : -1;
    const pay = num(part.pay) ?? 0;
    const nextAt = slabs.findIndex((slab, index) => index > paidAt && known(slab.more) && known(slab.pays_after) && Number(slab.pays_after) > pay);
    let nextLine = '';
    if (nextAt >= 0) {
        const next = slabs[nextAt], moved = rows[nextAt]?.moved;
        nextLine = `Next slab: ${nextWords(kind, ctx, rs(next.more))} → ${ctx.label} pays ${signedRs(next.pays_after)}${moved ? `${moved.at} (${moved.reason})` : ''}`;
    } else if (paidSlab && paidAt === slabs.length - 1) nextLine = 'You are on the top slab.';
    return {
        kind: 'month',
        valueLine,
        nowLine,
        amountHeader: AMOUNT_HEADER[kind] || 'On today\'s value',
        rows,
        nextLine,
    };
};

/* The over cycles of this head that a condition still lifts (today's rule:
   a month-level condition re-prices every cycle of the month, the finished
   ones too), per condition in the box's order: [{ scenario, nos: [1, 2] }]. */
const overCyclesLifted = (whatIf, headKey, overNos) => list(whatIf?.gates).map((scenario) => ({
    scenario,
    nos: [...new Set(list(scenario.changes)
        .filter((change) => change?.head === headKey && change.period_no != null && overNos.has(Number(change.period_no)) && Number(change.to) > Number(change.from))
        .map((change) => Number(change.period_no)))].sort((a, b) => a - b),
})).filter((item) => item.nos.length > 0);

/* A Kitty month with cycles: only the running cycle gets a table, and since
   its value is still being built the table shows what adding Kitty does. A
   cycle that is over is never moved by more Kitty; a cycle not started gets
   one line.
   Review 22-Oct-2026: "P1 and P2 are over, so they stay as they are." sat
   on the same opened row as the box's "P1 and P2 also go up: collection is
   checked on the whole month." So when a condition still lifts a cycle that
   is over (the money truth, owner rule 2 of round 2), the line says what
   cannot change it and what still can, in the box's words: "P1 and P2 are
   over, so more Kitty does not change them. If collection reaches 75%, P1
   and P2 also go up." With no such condition it reads as before.
   When today's conditions keep every "Then P3 pays" a slab lower than its
   row's rate, one line under the table says so ("Collection is below 75%,
   so P3 pays 1 slab down."); when only some rows are (a big add can meet a
   condition too), those rows name their rate ("₹600 at 3%"). */
const cyclesView = (ladder, parts, ctx) => {
    const asOf = ctx.whatIf?.as_of;
    const states = parts.map((part) => ({ part, state: cycleState(part.period, asOf) }));
    const runningPart = states.find((item) => item.state === 'running')?.part || null;
    const overParts = states.filter((item) => item.state === 'over').map((item) => item.part);
    const over = overParts.map((part) => `P${part.period.no}`);
    const lines = [];
    let running = null;
    if (runningPart) {
        const name = `P${runningPart.period.no}`;
        const word = ladder.value_kind === 'kitty_final' ? 'Final Value' : 'Kitty net';
        const rows = slabRows(runningPart, ctx, runningPart.period.no);
        const withThen = rows.filter((item) => item.thenValue != null);
        const moves = new Set(withThen.map((item) => (item.moved ? `${item.moved.dir}:${item.moved.n}` : '')));
        const allMoved = withThen.length > 0 && moves.size === 1 && !moves.has('');
        if (allMoved) {
            const { dir, n, cause } = withThen[0].moved;
            lines.push(`${cause[0].toUpperCase()}${cause.slice(1)}, so ${name} pays ${slabsWord(n)} ${dir}.`);
        } else {
            for (const item of rows) if (item.moved && item.moved.at) item.then = `${item.then}${item.moved.at}`;
        }
        running = {
            no: Number(runningPart.period.no),
            label: payoutPartLabel(runningPart),
            title: `${payoutPartLabel(runningPart)} · running · ${word} so far ${known(runningPart.value) ? signedRs(runningPart.value) : 'not reported'}`,
            amountHeader: AMOUNT_HEADER[ladder.value_kind] || 'On this Kitty',
            addHeader: 'Add more Kitty',
            thenHeader: `Then ${name} pays`,
            thenWords: `${name} pays`,
            rows,
        };
    }
    const lifted = overCyclesLifted(ctx.whatIf, ctx.headKey, new Set(overParts.map((part) => Number(part.period.no))));
    if (over.length && lifted.length) {
        lines.push(`${namesText(over)} ${over.length === 1 ? 'is over, so more Kitty does not change it.' : 'are over, so more Kitty does not change them.'}`);
        for (const { scenario, nos } of lifted) {
            lines.push(`If ${conditionWords(scenario.metric, scenario.category)} reaches ${Number(scenario.threshold_pct)}%, ${namesText(nos.map((no) => `P${no}`))} also ${nos.length === 1 ? 'goes' : 'go'} up.`);
        }
    } else if (over.length === 1) lines.push(`${over[0]} is over, so it stays as it is.`);
    else if (over.length > 1) lines.push(`${namesText(over)} are over, so they stay as they are.`);
    for (const item of states.filter((entry) => entry.state === 'ahead')) lines.push(`P${item.part.period.no} ${startsText(item.part.period.from)}.`);
    return { kind: 'cycles', running, lines };
};

/** One head's what-if, for the page (under the head's own lines) and the
 *  "Slab table" sheet; null when the row has no live what-if or the head no
 *  slab ladder (special tags and Kitty on bill never have one).
 *    month:  { kind: 'month', valueLine: 'Your Diamond sale: ₹5,43,017',
 *              nowLine: 'You get 0.25% now (store sale below 80%, so 1 slab down)',
 *              amountHeader: 'On this sale', rows, nextLine: 'Next slab: sell
 *              ₹23,52,475 more Diamond → Diamond pays ₹8,686 at 0.3% (store
 *              sale below 80%, so 1 slab down)' | 'You are on the top slab.' | '' }
 *    cycles: { kind: 'cycles', running: { title: 'P3 · 21–31 Oct · running ·
 *              Final Value so far ₹0', amountHeader, addHeader, thenHeader:
 *              'Then P3 pays', rows } | null, lines: ['Collection is below
 *              75%, so P3 pays 1 slab down.', 'P1 and P2 are over, so they
 *              stay as they are.' (or, when a condition still lifts them, 'P1
 *              and P2 are over, so more Kitty does not change them.', 'If
 *              collection reaches 75%, P1 and P2 also go up.'), 'P3 starts
 *              21 Oct.'] }
 *  A row: { rate: '0.25%' | '₹2,500', amount: '₹1,358', marker: '← you get
 *  this now' | '← if store sale reaches 80%' | '(top slab)' | '', note (the
 *  marker for the sheet: 'You get this now', 'Top slab', and 'Then pays at
 *  0.3% (store sale below 80%, so 1 slab down)' when the pay after adding is
 *  at another slab), add, then, moved, and the figures as numbers }.
 *  Whatever count of slabs and cycles the plan has. */
export const payoutHeadWhatIf = (row, headKey, label = '') => {
    const whatIf = payoutLiveWhatIf(row);
    const ladder = whatIf ? list(whatIf.heads).find((item) => item?.head === headKey) : null;
    if (!ladder) return null;
    const ctx = {
        whatIf,
        headKey,
        label: label || String(headKey ?? '').replace(/_/g, ' '),
        showroom: row?.branch_code || 'The showroom',
        notes: row?.heads?.[headKey]?.gates,
    };
    const parts = list(ladder.parts);
    if (parts.some((part) => part.period)) return cyclesView(ladder, parts, ctx);
    return parts[0] ? monthView(ladder, parts[0], ctx) : null;
};

/* "(+₹3,141)", "(−₹6,000)", '' for no change: worked on whole rupees, so the
   box adds up on screen. */
const gainText = (gain) => (!gain ? '' : `(${gain < 0 ? '−' : '+'}${rs(Math.abs(gain))})`);

/* The "What you could get" lines in their order: each condition, every
   condition at once, every head at its top slab, each scoring tier above
   today's, and the top slab with the best score. `group` orders the sheet's
   columns. */
const COMBINED_LABEL = {
    all_top: 'If every head reaches its top slab',
    all_top_best_score: 'Top slab everywhere + best score',
};
const ALL_MET_COLUMN = 'If all conditions are met';

/** "What you could get" of one person: { now, nowText, lines: [{ key, label,
 *  column, group, total, amount: '₹39,212', gain, gainText: '(+₹3,141)',
 *  sub: 'MMK needs ₹99,55,570 more sale.' }] }, every figure the person's
 *  final (scored) incentive in whole rupees; null when the row has no live
 *  what-if or nothing besides "Now". */
export const payoutCouldGet = (row) => {
    const whatIf = payoutLiveWhatIf(row);
    if (!whatIf) return null;
    const gates = list(whatIf.gates);
    const combined = list(whatIf.combined);
    const nowRaw = known(row?.total) ? row.total : [...gates, ...combined].map((entry) => entry.total_from).find(known);
    const now = whole(nowRaw);
    const lines = [];
    const add = (key, label, column, group, total, sub = '') => {
        const value = whole(total);
        if (value == null) return;
        const gain = now == null ? null : value - now;
        lines.push({ key, label, column, group, total: value, amount: signedRs(value), gain, gainText: gainText(gain), sub });
    };
    gates.forEach((scenario, index) => {
        const label = payoutGateLabel(scenario);
        add(`gate:${index}`, label, label, 0, scenario.total_to,
            [payoutGateNeedsText(scenario), overCyclesText(scenario, whatIf)].filter(Boolean).join(' '));
    });
    const allMet = combined.find((entry) => entry?.key === 'all_conditions');
    if (allMet && gates.length >= 2) add('all_conditions', gates.length === 2 ? 'If both are met' : `If all ${gates.length} are met`, ALL_MET_COLUMN, 1, allMet.total_to);
    const top = combined.find((entry) => entry?.key === 'all_top');
    if (top) add('all_top', COMBINED_LABEL.all_top, COMBINED_LABEL.all_top, 2, top.total_to);
    const score = whatIf.score;
    if (score && !score.negative) {
        const tiers = list(score.tiers);
        const nowAt = tiers.findIndex((tier) => tier.now === true);
        tiers.forEach((tier, index) => {
            const above = nowAt >= 0 ? index > nowAt : Number(tier.payout_pct) > Number(score.payout_pct);
            if (!above) return;
            const label = `If score reaches ${Number(tier.from_pct)}% (payout ${Number(tier.payout_pct)}%)`;
            add(`score:${index}`, label, label, 3 + Number(tier.from_pct) / 1e6, tier.total);
        });
    }
    const best = combined.find((entry) => entry?.key === 'all_top_best_score');
    if (best) add('all_top_best_score', COMBINED_LABEL.all_top_best_score, COMBINED_LABEL.all_top_best_score, 4, best.total_to);
    /* A person-level entry this page does not know reads in words. */
    combined.filter((entry) => entry?.key && !['all_conditions', 'all_top', 'all_top_best_score'].includes(entry.key)).forEach((entry) => {
        const label = `If ${String(entry.key).replace(/_/g, ' ')}`;
        add(`other:${entry.key}`, label, label, 5, entry.total_to);
    });
    if (!lines.length) return null;
    return { now, nowText: signedRs(now), lines };
};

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
 *  or unknown (never 0 for unknown). The what-if (each head's slab table
 *  and "What you could get") has sheets of its own; round 2 (owner
 *  22-Oct-2026) took round 1's "If … had reached" line off the gate notes,
 *  on the panel and here. */
export const payoutDetailLines = (row, { headDefs = [] } = {}) => {
    const lines = [];
    const add = (head, line, detail, figures = {}) => lines.push({ head, line, detail: fileWords(detail), target: null, achieved: null, ach: null, net: null, rate: null, amount: null, ...figures });
    const worked = payoutShowroomsWorkedText(row);
    if (worked) add('Showrooms', worked.title, worked.text);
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
        for (const note of (Array.isArray(h.gates) ? h.gates : [])) add(label, 'Condition', payoutGateLine(note, row?.showrooms));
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

export const PAYOUT_WORKBOOK_SHEET_NAMES = ['Report info', 'Payout', 'Details', 'What you could get', 'Slab table'];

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
 *  a live what-if. Round 2 (owner 22-Oct-2026, 13:37, "curnet opporchunaty
 *  ke base pr"): a month that is over has nothing more to reach, and says so
 *  first (its View live has no what-if either). A finalized month is a
 *  snapshot, and the what-if is worked out on live figures only; only an
 *  admin has "View live" on the page (`canViewLive`), so only the admin's
 *  file sends them there, everyone else is told the month is finalized. */
export const payoutWhatIfMissingText = ({ rows = [], finalized = false, canViewLive = false, monthOver = false } = {}) => {
    if (rows.some((row) => payoutLiveWhatIf(row))) return null;
    if (monthOver || rows.some((row) => row?.what_if && row.what_if.running === false)) return PAYOUT_MONTH_OVER_TEXT;
    if (finalized) {
        return canViewLive ? 'Worked out on live figures only: use View live on the page.'
            : 'Worked out on live figures only, and this month is finalized.';
    }
    if (rows.some((row) => row?.scoring_unavailable || row?.scoring?.unavailable)) {
        return 'The scorecard could not be read, so nothing is worked out for this month. Refresh to try again.';
    }
    return 'Not worked out for this payout. Refresh to try again.';
};
/* Review 22-Oct-2026: plain words (the server's self-check left this
   person's what-if out; "re-checked to the paisa" was jargon). */
const NOT_CHECKED = 'Not worked out for this person.';

const textCell = (value) => (value === null || value === undefined || value === '' ? null : String(value));
const W_CODE = 12, W_NAME = 24, W_ROOM = 10;

/** The five sheets of "Download Excel", for buildXlsx, from exactly what the
 *  page has: the payout rows on screen, the tab's heads (`headDefs`, for
 *  Details and the slab tables), the heads the CSV uses (`csvHeadDefs`: the
 *  page drops Kitty on bill in a month without the rule), the CSV's report
 *  meta, whether the month on screen is a finalized snapshot, whether this
 *  viewer has "View live" (an admin: `canViewLive`), and whether the month is
 *  over (`monthOver`), for the words saying why the what-if sheets are empty.
 *  "What you could get" and "Slab table" are worded by the same code as the
 *  page's box and head tables (payoutCouldGet, payoutHeadWhatIf). */
export const payoutWorkbookSheets = ({
    rows = [], headDefs = [], csvHeadDefs = headDefs, meta = {}, tabLabel = '', unit = '', isRso = true, finalized = false, canViewLive = false,
    monthOver = false,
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

    const why = payoutWhatIfMissingText({ rows: people, finalized, canViewLive, monthOver });
    const first = people.map(payoutLiveWhatIf).find(Boolean);
    const top = first ? [[PAYOUT_WHAT_IF_NOTE], [`As of ${dayText(first.as_of)}`]] : undefined;

    /* What you could get: one row per person, Now and one column per line of
       the box, in the box's order (each condition as first met across the
       people, every condition at once, every head at its top slab, each
       scoring tier, the top slab with the best score); blank where a line
       does not apply to that person. Whole rupees, as on the page. */
    const boxes = people.map((row) => ({ row, box: payoutCouldGet(row), live: Boolean(payoutLiveWhatIf(row)) }));
    const lineColumns = [];
    for (const { box } of boxes) {
        for (const line of box?.lines || []) {
            if (!lineColumns.some((column) => column.name === line.column)) lineColumns.push({ name: line.column, group: line.group, at: lineColumns.length });
        }
    }
    lineColumns.sort((a, b) => a.group - b.group || a.at - b.at);
    const could = {
        name: 'What you could get',
        columns: [...whoColumns(), { header: 'Now (₹)', type: 'money', width: 14 },
            ...lineColumns.map((column) => ({ header: `${column.name} (₹)`, type: 'money', width: Math.max(14, Math.min(40, column.name.length + 6)) }))],
        rows: [],
        ...(top ? { top } : {}),
    };

    const slab = {
        name: 'Slab table',
        columns: [
            ...whoColumns(),
            { header: 'Head', type: 'text', width: 16 }, { header: 'Cycle', type: 'text', width: 16 }, { header: 'Slab', type: 'text', width: 10 },
            { header: 'On today\'s value (₹)', type: 'money', width: 18 }, { header: 'Note', type: 'text', wrap: true, width: 36 },
            { header: 'Add more to reach (₹)', type: 'money', width: 20 }, { header: 'Then pays (₹)', type: 'money', width: 16 },
        ],
        rows: [],
        ...(top ? { top } : {}),
    };

    if (why) {
        could.rows.push([why]);
        slab.rows.push([why]);
    } else {
        for (const { row, box, live } of boxes) {
            if (!live) {
                could.rows.push([...who(row), NOT_CHECKED]);
                slab.rows.push([...who(row), NOT_CHECKED]);
                continue;
            }
            const byColumn = new Map((box?.lines || []).map((line) => [line.column, line.total]));
            could.rows.push([...who(row), whole(row.total), ...lineColumns.map((column) => (byColumn.has(column.name) ? byColumn.get(column.name) : null))]);
            for (const ladder of list(row.what_if.heads)) {
                const label = headLabels[ladder.head] || String(ladder.head ?? '').replace(/_/g, ' ');
                const view = payoutHeadWhatIf(row, ladder.head, label);
                const table = view?.kind === 'cycles' ? view.running : view;
                for (const item of table?.rows || []) {
                    slab.rows.push([...who(row), label, view.kind === 'cycles' ? table.label : null, item.rate,
                        whole(item.amountValue), item.note || null, whole(item.addValue), whole(item.thenValue)]);
                }
            }
        }
        if (!slab.rows.length) slab.rows.push([`No head on this ${tabLabel ? `${tabLabel} ` : ''}payout has slabs.`]);
        if (!could.rows.length) could.rows.push([`Nothing more to reach for any ${unit || (isRso ? 'RSO' : 'person')}.`]);
    }

    return [
        { name: 'Report info', columns: [{ header: 'Field', type: 'text', width: 30 }, { header: 'Value', type: 'text', wrap: true, width: 100 }], rows: payoutReportInfoRows(meta, people.length) },
        payout,
        details,
        could,
        slab,
    ];
};
