import { compactRs, fullN, fullRs } from '../../utils/numberFormat.js';
import { istTimestamp, REPORT_TIME_ZONE } from '../../utils/csv.js';
import {
    payoutBillList, payoutKittyCarries, payoutKittyPendingNote, payoutReportColumns, payoutShareText, payoutTargetText,
} from './targetEditorModel.js';
import { payoutRs, scorecardUnreadable } from './payoutRowFace.js';

/* Incentive (₹): the words an opened payout row shares with "Download
   Excel", the what-if lines, and the sheets of that file (round 3, owner
   22-Oct-2026, 15:00: one sheet per head, column-wise — see the workbook
   section at the end).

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
 *  reads payoutCarryWindowText instead. A window not started yet names only
 *  its target and its first day. */
export const payoutPeriodText = (p, targetBlank = false) => {
    if (p.not_trading) return 'Showroom not trading';
    if (p.sync_pending) return `target ${!targetBlank && known(p.target) ? rs(p.target) : 'not set'}`;
    if (p.not_started === true) return `target ${known(p.target) ? compactRs(p.target) : 'not set'} · ${startsText(p.from)}`;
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
    /* `up`: the slabs an up-condition adds ("↑1"); a down note names none. */
    if (match) return { metric: match[1], dir: match[2] === '<' ? 'down' : 'up', threshold: Number(match[3]), up: match[4] ? Number(match[4]) : null };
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
        return {
            key: String(slab.no ?? index),
            no,
            rate: rateText(slab.rate, slab.rate_type),
            amountValue,
            amount: amountValue == null ? '—' : signedRs(amountValue),
            marker: words ? `← ${words}${top ? ' (top slab)' : ''}` : top ? '(top slab)' : '',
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

/* The "Next slab" of a part, as the page words it and the head sheets list
   it: the lowest slab above today's paid one that adding brings within reach
   (its `more` is set) and that pays more than today; -1 when none. */
const nextSlabIndex = (part) => {
    const slabs = list(part?.slabs);
    const paidNo = num(part?.paid);
    const paidAt = paidNo == null ? -1 : slabs.findIndex((slab) => Number(slab.no) === paidNo);
    const pay = num(part?.pay) ?? 0;
    return slabs.findIndex((slab, index) => index > paidAt && known(slab.more) && known(slab.pays_after) && Number(slab.pays_after) > pay);
};
const nextSlabOf = (part) => {
    const index = nextSlabIndex(part);
    return index >= 0 ? list(part.slabs)[index] : null;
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
    const nextAt = nextSlabIndex(part);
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

/** One head's what-if, for the page (under the head's own lines); null when
 *  the row has no live what-if or the head no slab ladder (special tags and
 *  Kitty on bill never have one). Round 3 (owner 22-Oct-2026, 15:00): the
 *  "Slab table" sheet is gone; each head's sheet lists the same slabs as
 *  columns ("At 0.3% (₹)") and the same next slab (nextSlabIndex).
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
 *  this now' | '← if store sale reaches 80%' | '(top slab)' | '', add, then,
 *  moved (the slab the pay after adding is really at, and why, when that is
 *  another slab), and the figures as numbers }.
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

/* The scoring tiers above today's (the box's lines and the Scoring sheet's
   columns): none for a negative incentive, which is kept in full at every
   score (owner 1-Oct-2026). */
const scoreTiersAbove = (score) => {
    if (!score || score.negative) return [];
    const tiers = list(score.tiers);
    const nowAt = tiers.findIndex((tier) => tier.now === true);
    return tiers.map((tier, index) => ({ tier, index }))
        .filter(({ tier, index }) => (nowAt >= 0 ? index > nowAt : Number(tier.payout_pct) > Number(score.payout_pct)));
};
/* 'If score reaches 101% (payout 110%)'. */
const scoreTierLabel = (tier) => `If score reaches ${Number(tier.from_pct)}% (payout ${Number(tier.payout_pct)}%)`;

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
    for (const { tier, index } of scoreTiersAbove(whatIf.score)) {
        const label = scoreTierLabel(tier);
        add(`score:${index}`, label, label, 3 + Number(tier.from_pct) / 1e6, tier.total);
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

/* ─── the workbook (round 3: one sheet per head) ──────────────────────── */

/* Owner 22-Oct-2026, 14:55 IST, with a screenshot of the live "Details"
   sheet: "excel me kuch samjh he nhi aa rha h yaar Muje Diamond, PJWS, Kitty
   ka alag alag sheet bna do yaar samjh he nhi aa rha h colon wise chaiye
   muje or easy to understand chaiye target ach posibilty ke sath abhi
   gichpich hui h". 15:00, on the preview: "Aisa banao, purani 2 sheet hata
   do" — "Details" and "Slab table" are gone.
   So "Download Excel" is Report info and Payout (= the CSV) as before; then
   one sheet per head the tab has — RSO: Diamond, Antique / PJWS, Kitty,
   Collection, Kitty on bill; staff: Sale, Diamond, Antique / PJWS, Kitty —
   each only when someone in the download has that head; Scoring when the
   month is scored; and "What you could get" as round 2 left it.
   A head sheet has one row per person who has that head, one thing per
   column: who, the target and the achievement (or the showroom figures),
   the condition, the slab now and what it paid, then the possibility: what
   every slab pays on today's value, what the head pays if each condition is
   met, and the next slab (how much more, and what it then pays). Kitty on
   bill has one row per bill.
   Every figure is one the page already has (the row's heads and its
   what-if); nothing is worked out here beyond rounding and adding a
   condition's change to today's head figure. The count of slabs,
   conditions, Kitty cycles, scoring parameters and tiers comes from the rows
   ("kal ko change ho to khud adjust kare"). Rupees are whole, rounded as the
   page rounds them; a head total, a base and a final incentive are rounded
   as the Payout sheet rounds them, so the two sheets show one figure. Kitty
   on bill keeps its paise. A blank cell is "not applicable" or "not known",
   never 0.
   Review 22-Oct-2026 (same round): "If {condition} reaches" is the head's
   incentive then on every head sheet (a tag bonus that moves with the slab
   counts); the next slab names the slab it is paid at ("0.3% (1 slab
   down)"); Diamond / Antique show the special-tag sale and the sale the
   slabs are paid on when they differ from the sale; a head's parts add up
   to the head (paise kept only where whole rupees would miss); "Slab now"
   is left out where the row cannot tell the slab (Collection and a
   one-cycle Kitty carry none without a what-if), and a flat RSO slab reads
   "₹2,000"; Kitty carries the page's warnings in a Note. */

/* The CSV's report block as Field / Value, in the CSV's order (toReportMeta):
   the same meta, the same words, the '# ' left off. */
const metaValue = (value) => (Array.isArray(value) ? value.filter((item) => item !== null && item !== undefined && item !== '').join('; ') : value);
const metaEntries = (entries) => {
    if (!entries) return [];
    const pairs = Array.isArray(entries) ? entries.map((item) => (Array.isArray(item) ? item : [item?.label, item?.value])) : Object.entries(entries);
    return pairs.map(([label, value]) => [label, metaValue(value)])
        .filter(([label, value]) => label && value !== null && value !== undefined && value !== '');
};
/** Report info: the CSV block, then "Sheets" naming every other sheet
 *  written, in its order (`sheetNames`). */
export const payoutReportInfoRows = (meta = {}, rowCount = 0, sheetNames = []) => {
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
    add('Sheets', list(sheetNames).join(' · '));
    return rows;
};

/* "2026-10-22" → "22 Oct 2026". */
const dayText = (ymd) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd ?? ''));
    return match ? `${Number(match[3])} ${MONTH_SHORT[Number(match[2]) - 1]} ${match[1]}` : String(ymd ?? '');
};

/** Why "What you could get" holds nothing, in plain words; null when a row
 *  has a live what-if. Round 2 (owner 22-Oct-2026, 13:37, "curnet
 *  opporchunaty ke base pr"): a month that is over has nothing more to reach,
 *  and says so first (its View live has no what-if either). A finalized
 *  month is a snapshot, and the what-if is worked out on live figures only;
 *  only an admin has "View live" on the page (`canViewLive`), so only the
 *  admin's file sends them there, everyone else is told the month is
 *  finalized. */
export const payoutWhatIfMissingText = ({ rows = [], finalized = false, canViewLive = false, monthOver = false } = {}) => {
    if (rows.some((row) => payoutLiveWhatIf(row))) return null;
    if (monthOver || rows.some((row) => row?.what_if && row.what_if.running === false)) return PAYOUT_MONTH_OVER_TEXT;
    if (finalized) {
        return canViewLive ? 'Worked out on live figures only: use View live on the page.'
            : 'Worked out on live figures only, and this month is finalized.';
    }
    if (rows.some(scorecardUnreadable)) {
        return 'The scorecard could not be read, so nothing is worked out for this month. Refresh to try again.';
    }
    if (rows.some((row) => row.heads?.kitty?.periods_pending)) return 'Estimates are waiting for the pending Kitty cycles to sync.';
    return 'Not worked out for this payout. Refresh to try again.';
};

/** The one top row of a head sheet without possibility columns: the same
 *  cases as payoutWhatIfMissingText, about those columns; null when a row
 *  of the download has a live what-if. */
export const payoutPossibilityMissingText = ({ rows = [], finalized = false, canViewLive = false, monthOver = false } = {}) => {
    if (rows.some((row) => payoutLiveWhatIf(row))) return null;
    if (monthOver || rows.some((row) => row?.what_if && row.what_if.running === false)) return 'This month is over, so there are no possibility columns.';
    if (finalized) {
        return canViewLive ? 'Possibility columns are worked out on live figures only: use View live on the page.'
            : 'Possibility columns are worked out on live figures only, and this month is finalized.';
    }
    if (rows.some(scorecardUnreadable)) return 'The scorecard could not be read, so no possibility is worked out. Refresh to try again.';
    if (rows.some((row) => row.heads?.kitty?.periods_pending)) return 'Possibility columns are waiting for the pending Kitty cycles to sync.';
    return 'Possibility columns are not worked out for this payout. Refresh to try again.';
};
/* A head sheet where some people have a what-if and some do not (the
   server's self-check left theirs out). */
export const PAYOUT_POSSIBILITY_BLANK_TEXT = 'Blank possibility columns: not worked out for that person.';
const SCORECARD_UNREAD_TEXT = 'Scorecard could not be read, so the payout is on hold. Refresh to try again.';
const NO_BILL_TEXT = 'No bill qualified this month.';
/* Review 22-Oct-2026: plain words (the server's self-check left this
   person's what-if out; "re-checked to the paisa" was jargon). */
const NOT_CHECKED = 'Not worked out for this person.';

const textCell = (value) => (value === null || value === undefined || value === '' ? null : String(value));
const W_CODE = 12, W_NAME = 24, W_ROOM = 10, W_MONEY = 14, W_WHAT = 16, W_PCT = 10, W_SLAB = 12, W_NOTE = 40;

/* A head total, a base or a final incentive as the Payout sheet (the CSV)
   rounds it, so the head sheet and the Payout sheet show one figure. */
const payoutRupees = (value) => (known(value) ? Math.round(Number(value)) : null);

/* The parts of a head on its sheet (Slab pay + Tag bonus + Special tags;
   Kitty pay + Cut; each Kitty cycle's Pays) must add up to the head's
   column (owner's spec, round 3). Review 22-Oct-2026: rounded one by one
   they can miss it by a rupee (₹8,000.50 + ₹450.50 + ₹1,200 → 8,001 + 451
   + 1,200 = 9,652 beside a head of 9,651). So a person's parts are whole
   rupees when those add up to the head as the Payout sheet rounds it, and
   otherwise keep their paise, which add up to the head's own figure to the
   paisa (the writer shows paise only on a figure that has them). Parts that
   do not add up to the paisa either are left whole: paise would not help.
   A blank part (null) stays blank. Rounding only, no new money maths. */
const paiseOf = (value) => Math.round(Number(value) * 100) / 100;
const addingUp = (parts, total) => {
    const values = parts.map((value) => (known(value) ? Number(value) : null));
    const wholes = values.map((value) => (value === null ? null : whole(value) + 0));
    const headRupees = payoutRupees(total);
    if (headRupees === null || wholes.reduce((sum, value) => sum + (value ?? 0), 0) === headRupees) return wholes;
    const paise = values.map((value) => (value === null ? null : paiseOf(value) + 0));
    const paiseSum = paise.reduce((sum, value) => sum + (value ?? 0), 0);
    return Math.abs(paiseSum - Number(total)) < 0.005 ? paise : wholes;
};

/* The Kitty warnings the page shows under the head, short: period data
   still syncing (the monthly figure is shown), and the cycles' net not the
   month's net. */
const kittyNote = (head) => [
    head?.not_trading ? 'Showroom not trading' : '',
    payoutKittyPendingNote(head),
    head?.periods_stale ? 'Period data syncing: monthly figure for now' : '',
    head?.reconcile ? `Period net ${rs(head.reconcile.periods_net)} ≠ month net ${rs(head.reconcile.month_net)}: check before finalizing` : '',
].filter(Boolean).join(' · ') || null;
const isHead = (head) => head !== null && typeof head === 'object' && !Array.isArray(head);
const firstUpper = (text) => (text ? `${text[0].toUpperCase()}${text.slice(1)}` : text);
/* A target left blank is counted as ₹0 by the engine (OQ-16) but is not a
   figure anyone set: blank. */
const targetCell = (head) => (head?.target_blank ? null : whole(head?.target));

/* Excel allows none of / \ ? * : [ ] in a sheet name, so "Antique / PJWS"
   is written "Antique - PJWS"; 31 characters at most. */
const sheetNameOf = (label) => String(label ?? '').replace(/\s*[\\/]\s*/g, ' - ').replace(/[[\]:*?]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 31).trim() || 'Sheet';

/* ─── a head's Condition and Slab now ─────────────────────────────────── */

/* The panel's gate words (payoutGateInfo), shortened for a cell. */
const CONDITION_NAME = {
    store_total_sale: 'Store sale',
    store_sale_80: 'Store sale',
    collection: 'Collection',
    kitty_vs_store_kitty: 'Showroom Kitty',
};
const conditionName = (metric, headKey, showrooms) => {
    const name = metric === 'store_category_sale'
        ? `Store ${CATEGORY_LABEL[HEAD_CATEGORY[headKey]] || 'category'} sale`
        : CONDITION_NAME[metric] || firstUpper(String(metric ?? 'condition').replace(/_/g, ' '));
    return showrooms?.length > 1 && SHOWROOM_GATES.has(metric) ? `${name} (${payoutShowroomCodes(showrooms)})` : name;
};

/** A head's conditions for its sheet's Condition column, in short plain
 *  words: "Store sale below 80% → 1 slab down", "Collection reached 100% →
 *  1 slab up". Two conditions on one side are named together and move the
 *  slab once: the engine takes the strongest one on each side, never the
 *  sum. A note this page cannot read is written as sent; '' when none. */
export const payoutConditionText = (head, headKey, showrooms) => {
    const notes = list(head?.gates).map((note) => ({ note, gate: noteGate(note) }));
    const side = (dir, count) => {
        const named = notes.filter(({ gate }) => gate?.dir === dir)
            .map(({ gate }) => `${conditionName(gate.metric, headKey, showrooms)} ${dir === 'down' ? 'below' : 'reached'} ${gate.threshold}%`);
        return named.length ? `${named.join(' · ')} → ${count > 0 ? slabsWord(count) : 'slab'} ${dir}` : '';
    };
    const ups = notes.filter(({ gate }) => gate?.dir === 'up').map(({ gate }) => gate.up || 1);
    return [
        side('down', Number(head?.slab_down) || 0),
        side('up', Number(head?.slab_up) || (ups.length ? Math.max(...ups) : 0)),
        ...notes.filter(({ gate }) => !gate).map(({ note }) => String(note)),
    ].filter(Boolean).join(' · ');
};

/* The slab a head (or its month part) is paid at now, as its ladder writes
   it: { known, text }, text "0.25%" or a flat "₹2,500", null when no slab
   is paid. From the live what-if when the row has one, else from the head
   itself (a staff head on a flat slab sends no rate: its pay is the slab).
   Review 22-Oct-2026: `known` is false when the row cannot tell — the
   engine's Collection head and a one-cycle Kitty head carry no slab at all,
   so without a what-if (a month over, a finalized snapshot) their slab is
   not known, which is not "no slab"; the sheet then leaves the column out
   (or, beside people whose slab is known, says "Not known"). An RSO
   Diamond / Antique head on a flat slab sends its ₹ rate as slab_rate with
   no rate type: its slab pay is then that rate, so it reads "₹2,000", never
   "2000%"; in the one case a % slab could pay the same (a sale of about
   ₹100) the slab is not known rather than guessed. */
const UNKNOWN_SLAB = { known: false, text: null };
const hasField = (object, field) => Object.prototype.hasOwnProperty.call(object, field);
const slabNow = (head, part) => {
    if (part) {
        const paid = num(part.paid);
        const slab = paid == null || part.negative ? null : list(part.slabs).find((item) => Number(item.no) === paid);
        return { known: true, text: slab ? rateText(slab.rate, slab.rate_type) : null };
    }
    if (!isHead(head) || !['slab_rate', 'slab_pay', 'slab_no'].some((field) => hasField(head, field))) return UNKNOWN_SLAB;
    if (head.slab_rate === null || head.slab_rate === undefined) {
        return { known: true, text: known(head.slab_pay) && Number(head.slab_pay) > 0 ? rs(head.slab_pay) : null };
    }
    if (!known(head.slab_rate)) return UNKNOWN_SLAB;
    const rate = Number(head.slab_rate);
    if (!(rate > 0) && head.slab_no == null) return { known: true, text: null };
    /* Only the RSO Diamond / Antique heads send a flat rate this way (they
       carry the special tags and tag bonus; a staff head sends null). */
    const rsoCategory = ['slab_no', 'special_pay', 'tag_bonus_pay', 'special_sale'].some((field) => hasField(head, field));
    const flatFits = rsoCategory && rate > 0 && known(head.slab_pay) && paiseOf(head.slab_pay) === paiseOf(rate);
    if (!flatFits) return { known: true, text: `${rate}%` };
    const base = known(head.actual) ? Math.max(0, Number(head.actual) - (known(head.special_sale) ? Number(head.special_sale) : 0)) : null;
    const pctFits = base !== null && paiseOf(base * rate / 100) === paiseOf(head.slab_pay);
    return pctFits ? UNKNOWN_SLAB : { known: true, text: rs(rate) };
};
const NOT_KNOWN = 'Not known';
/* The "Slab now" column of a sheet, or none when nobody's slab is known. */
const slabNowColumns = (entries, slabOf, header = 'Slab now') => (entries.some((entry) => slabOf(entry).known)
    ? [column(header, 'text', (entry) => { const now = slabOf(entry); return now.known ? now.text : NOT_KNOWN; }, W_SLAB)]
    : []);

/* One Kitty cycle's Slab cell: its slab, "Starts 21 Oct" before it starts,
   "Carried to P3" / "Not carried (month ends)" for a carried negative,
   "Cut 10%" for a cut (Previous slab: "Cut 2.5% (P1 slab)"). */
const cycleSlabText = (head, period) => {
    if (!period) return null;
    if (period.not_trading) return 'Showroom not trading';
    if (period.sync_pending) return 'Sync pending';
    if (period.not_started === true) return firstUpper(startsText(period.from));
    const periods = list(head?.periods);
    const at = periods.indexOf(period);
    const nextNo = at >= 0 && at < periods.length - 1 ? periods[at + 1].no : null;
    const rate = known(period.cut_rate) ? ` ${Number(period.cut_rate)}%` : '';
    if (known(period.negative_cut) && Number(period.negative_cut) > 0) return `Cut${rate}${period.cut_from_period ? ` (P${period.cut_from_period} slab)` : ''}`;
    const carries = payoutKittyCarries(head);
    if (carries ? period.slab_rate == null || Number(period.final_value) < 0 : Number(period.net_value) < 0) {
        if (carries) return nextNo != null ? `Carried to P${nextNo}` : 'Not carried (month ends)';
        return rate ? `Cut${rate}` : 'No slab';
    }
    return known(period.slab_rate) ? `${Number(period.slab_rate)}%` : null;
};

/* ─── the possibility columns ─────────────────────────────────────────── */

const headLadder = (row, key) => list(payoutLiveWhatIf(row)?.heads).find((ladder) => ladder?.head === key) || null;
/* A head's one month-level part (Diamond, Antique, Collection, a one-cycle
   Kitty, every staff head); null for a Kitty month with cycles. */
const monthPart = (row, key) => list(headLadder(row, key)?.parts).find((part) => !part.period) || null;
/* The Kitty cycle running on the what-if's date; null when none is. */
const runningPart = (row, key) => {
    const asOf = payoutLiveWhatIf(row)?.as_of;
    return list(headLadder(row, key)?.parts).find((part) => part.period && cycleState(part.period, asOf) === 'running') || null;
};

/* A column: its header, cell type, width, and its cell for an entry (a
   payout row; on Kitty on bill, a bill). */
const column = (header, type, cell, width) => ({ header, type, cell, ...(width ? { width } : {}) });

/* One "At {rate} (₹)" column per slab of the head's ladder, in threshold
   order, the union over the people (a month has one ladder; this guards).
   Its cell is what that slab's own rate pays on today's value
   (pay_on_value, "5 par ye, 10 par kitna"), blank below zero. A flat slab
   pays the same on any value, so its column is named by its threshold: "At
   ≥ 80% (₹)". */
const slabKey = (slab) => `${Number(slab?.from_pct)}|${Number(slab?.rate)}|${slab?.rate_type === 'flat' ? 'flat' : 'pct'}`;
const slabColumns = (entries, partOf) => {
    const found = new Map();
    for (const entry of entries) {
        for (const slab of list(partOf(entry)?.slabs)) if (!found.has(slabKey(slab))) found.set(slabKey(slab), slab);
    }
    const slabs = [...found.values()].sort((a, b) => Number(a.from_pct) - Number(b.from_pct) || Number(a.rate) - Number(b.rate));
    const plain = (slab) => (slab.rate_type === 'flat' ? `At ≥ ${Number(slab.from_pct)}% (₹)` : `At ${Number(slab.rate)}% (₹)`);
    return slabs.map((slab) => {
        const key = slabKey(slab);
        const header = slabs.filter((other) => plain(other) === plain(slab)).length > 1
            ? `At ${rateText(slab.rate, slab.rate_type)} from ${Number(slab.from_pct)}% (₹)` : plain(slab);
        return column(header, 'money', (entry) => {
            const part = partOf(entry);
            const own = part && !part.negative ? list(part.slabs).find((item) => slabKey(item) === key) : null;
            return own ? whole(own.pay_on_value) : null;
        }, W_MONEY);
    });
};

/* The conditions (what_if.gates) that change this head for anyone on the
   sheet, one column each, named as "What you could get" names them ("If
   store sale reaches 80%"), in the order first met. */
const gateLabelsFor = (entries, key) => {
    const labels = [];
    for (const row of entries) {
        for (const scenario of list(payoutLiveWhatIf(row)?.gates)) {
            const label = payoutGateLabel(scenario);
            if (!labels.includes(label) && list(scenario.changes).some((change) => change?.head === key)) labels.push(label);
        }
    }
    return labels;
};
const scenarioFor = (row, label) => list(payoutLiveWhatIf(row)?.gates).find((scenario) => payoutGateLabel(scenario) === label) || null;

/* A head's amount if a condition were met: today's head total plus that
   condition's change to it (to each cycle, on Kitty): its slab pay, and a
   cut or a tag bonus that moves with it; special tags never move. Today's
   head total when the condition does not move this head.
   Review 22-Oct-2026: Diamond / Antique read the slab pay alone here, so a
   head with a tag bonus or special tags read LOWER if the condition were met
   (₹9,650 today, "If store sale reaches 80%" ₹9,600, the tag bonus change
   lost). Every head sheet now reads the head's incentive then, as the Kitty
   sheet did, so the column is beside "{Head} incentive (₹)" like for like. */
const headAmountThen = (head, scenario, key) => {
    if (!known(head?.total)) return null;
    const delta = (from, to) => (known(from) && known(to) ? Number(to) - Number(from) : 0);
    return list(scenario?.changes).filter((change) => change.head === key)
        .reduce((sum, change) => sum + delta(change.from, change.to) - delta(change.cut_from, change.cut_to) + delta(change.bonus_from, change.bonus_to), Number(head.total));
};
/* One "If {condition} reaches {t}% (₹)" column per condition that moves
   this head for someone on the sheet: the head's incentive then. */
const gateColumns = (entries, key, headOf) => gateLabelsFor(entries, key).map((gateLabel) => column(`${gateLabel} (₹)`, 'money', (row) => {
    const scenario = scenarioFor(row, gateLabel);
    return scenario ? whole(headAmountThen(headOf(row), scenario, key)) : null;
}, W_WHAT));

/* The slab the next slab's pay is really paid at, as the page's Next slab
   line names it: "0.3% (1 slab down)" when today's conditions keep that pay
   a slab lower (or higher) than the slab the extra reaches, its own rate
   ("0.35%") when they do not, blank when the figures cannot show it (a cut,
   a carry rule: the page then names no rate either). Review 22-Oct-2026:
   beside "At 0.35% (₹)" the bare ₹8,686 read as that slab's pay; it is
   0.3% (store sale below 80%, so 1 slab down), as the page says. */
const nextPaidAtText = (part) => {
    const index = nextSlabIndex(part);
    if (index < 0) return null;
    const slabs = list(part.slabs);
    const slab = slabs[index];
    const after = slabPaidAfter(part, slab, slabs);
    if (!after) return null;
    const rate = rateText(after.rate, after.rate_type);
    const moved = Number(slab.no) - Number(after.no);
    return moved === 0 ? rate : `${rate} (${slabsWord(Math.abs(moved))} ${moved > 0 ? 'down' : 'up'})`;
};

/* "Next slab: … (₹)", "Next slab: paid at" and "Next slab: you get (₹)": the
   page's next slab (nextSlabIndex): what must be added to reach it, the slab
   it is then paid at (nextPaidAtText, when anyone's can be shown), and what
   the part then pays (pays_after, every condition applied as the engine
   would). There when anyone on the sheet has a what-if for the part; blank
   for a person on the top slab or with nothing in reach. */
const nextColumns = (entries, partOf, moreHeader, prefix = 'Next slab') => {
    if (!entries.some((entry) => partOf(entry))) return [];
    const paidAt = (entry) => { const part = partOf(entry); return part ? nextPaidAtText(part) : null; };
    return [
        column(moreHeader, 'money', (entry) => whole(nextSlabOf(partOf(entry))?.more), W_WHAT),
        ...(entries.some((entry) => paidAt(entry)) ? [column(`${prefix}: paid at`, 'text', paidAt, W_WHAT)] : []),
        column(`${prefix}: you get (₹)`, 'money', (entry) => whole(nextSlabOf(partOf(entry))?.pays_after), W_WHAT),
    ];
};
/* The next slab's words by what the rate is applied to (value_kind). */
const NEXT_HEADER = {
    own_sale: () => 'Next slab: sell more (₹)',
    kitty_net: () => 'Next slab: add Kitty (₹)',
    kitty_final: () => 'Next slab: add Kitty (₹)',
    collection: () => 'Next slab: collect more (₹)',
    store_sale: () => 'Next slab: store sells more (₹)',
    store_category_sale: (label) => `Next slab: store sells more ${label} (₹)`,
    store_kitty_net: () => 'Next slab: store adds Kitty (₹)',
};
const nextHeader = (entries, key, label) => {
    const kind = entries.map((row) => headLadder(row, key)?.value_kind).find(Boolean);
    return NEXT_HEADER[kind] ? NEXT_HEADER[kind](label) : 'Next slab: add more (₹)';
};

/* The one top row of a sheet with possibility columns: why they are empty
   (nobody has a what-if), or that some people's are blank; else none. */
const possibilityTop = (entries, why) => {
    if (why) return [[why]];
    return entries.some((row) => !payoutLiveWhatIf(row)) ? [[PAYOUT_POSSIBILITY_BLANK_TEXT]] : undefined;
};

/* ─── the head sheets ─────────────────────────────────────────────────── */

/* A month-level slab head: RSO Diamond / Antique (own target or showroom
   share), Collection, a head this page does not know; staff Sale, Diamond /
   Antique (store share) and Kitty (store target). */
const slabHeadSheet = (def, holders, ctx, staff) => {
    const key = def.key;
    const label = def.label;
    const head = (row) => row.heads[key];
    const partOf = (row) => monthPart(row, key);
    const pct = (value) => num(value);
    const basis = [];
    const pay = [];
    let conditionAlways = false;
    if (staff && key === 'sale') {
        basis.push(column('Store target (₹)', 'money', (row) => targetCell(head(row)), W_MONEY),
            column('Store sale (₹)', 'money', (row) => whole(head(row).actual), W_MONEY),
            column('Ach %', 'pct', (row) => pct(head(row).achievement_pct), W_PCT));
    } else if (staff && HEAD_CATEGORY[key]) {
        /* The showroom's share of the category: its category sale ÷ its sale
           (the Sale head's store sale, the same figure the engine divided). */
        conditionAlways = true;
        basis.push(column('Store total sale (₹)', 'money', (row) => whole(row.heads.sale?.actual), W_MONEY),
            column(`Store ${label} sale (₹)`, 'money', (row) => whole(head(row).actual), W_MONEY),
            column(`${label} share %`, 'pct', (row) => pct(head(row).achievement_pct), W_PCT));
    } else if (staff && key === 'kitty') {
        basis.push(column('Store target (₹)', 'money', (row) => targetCell(head(row)), W_MONEY),
            column('New Value (₹)', 'money', (row) => whole(head(row).actual), W_MONEY),
            column('Ach %', 'pct', (row) => pct(head(row).achievement_pct), W_PCT),
            column('Net (₹)', 'money', (row) => whole(head(row).net_value), W_MONEY));
    } else if (!staff && HEAD_CATEGORY[key]) {
        /* A month picks one basis per head; both groups appear only if the
           rows carry both. */
        conditionAlways = true;
        const share = (row) => head(row).basis === 'showroom_share';
        if (holders.some((row) => !share(row))) {
            basis.push(column('Target (₹)', 'money', (row) => (share(row) ? null : targetCell(head(row))), W_MONEY),
                column('Achieved (₹)', 'money', (row) => (share(row) ? null : whole(head(row).actual)), W_MONEY),
                column('Ach %', 'pct', (row) => (share(row) ? null : pct(head(row).achievement_pct)), W_PCT));
        }
        if (holders.some(share)) {
            basis.push(column(`Showroom ${label} sale (₹)`, 'money', (row) => (share(row) ? whole(head(row).share_actual) : null), W_MONEY),
                column('Showroom total sale (₹)', 'money', (row) => (share(row) ? whole(head(row).share_total) : null), W_MONEY),
                column('Showroom share %', 'pct', (row) => (share(row) ? pct(head(row).share_pct) : null), W_PCT),
                column('Own sale (₹)', 'money', (row) => (share(row) ? whole(head(row).actual) : null), W_MONEY));
        }
        /* Review 22-Oct-2026: the slab % is paid on the own sale less the
           special-tag sale (special tags pay on their own), so "At 0.5%" is
           not 0.5% of "Achieved" when someone sold special tags. The
           special-tag sale the engine sent, and the sale the slabs are paid
           on (the what-if's own figure, the page's "Your Diamond sale"),
           each only when it differs for someone on the sheet. */
        const nonZero = (value) => known(value) && Number(value) !== 0;
        if (holders.some((row) => nonZero(head(row).special_sale))) {
            basis.push(column('Special tag sale (₹)', 'money', (row) => whole(head(row).special_sale), W_MONEY));
        }
        const paidOn = (row) => num(partOf(row)?.value);
        if (holders.some((row) => paidOn(row) !== null && whole(paidOn(row)) !== whole(head(row).actual))) {
            basis.push(column('Slab paid on (₹)', 'money', (row) => whole(paidOn(row)), W_MONEY));
        }
        /* Slab pay + Tag bonus + Special tags = the head (the tag bonus and
           the special tags only when someone on the sheet has one), to the
           rupee — or, for a person whose whole-rupee parts would miss the
           head by a rupee, to the paisa (addingUp). */
        const parts = (row) => addingUp([head(row).slab_pay, head(row).tag_bonus_pay, head(row).special_pay], head(row).total);
        const any = (field) => holders.some((row) => nonZero(head(row)[field]));
        pay.push(column('Slab pay (₹)', 'money', (row) => parts(row)[0], W_MONEY));
        if (any('tag_bonus_pay')) pay.push(column('Tag bonus (₹)', 'money', (row) => parts(row)[1], W_MONEY));
        if (any('special_pay')) pay.push(column('Special tags (₹)', 'money', (row) => parts(row)[2], W_MONEY));
    } else {
        basis.push(column('Target (₹)', 'money', (row) => targetCell(head(row)), W_MONEY),
            column(key === 'collection' ? 'Collected (₹)' : 'Achieved (₹)', 'money', (row) => whole(head(row).actual), W_MONEY),
            column('Ach %', 'pct', (row) => pct(head(row).achievement_pct), W_PCT));
    }
    const columns = [
        ...ctx.whoColumns,
        ...basis,
        ...(conditionAlways || holders.some((row) => list(head(row).gates).length)
            ? [column('Condition', 'text', (row) => textCell(payoutConditionText(head(row), key, row.showrooms)))] : []),
        ...slabNowColumns(holders, (row) => slabNow(head(row), partOf(row))),
        ...pay,
        column(`${label} incentive (₹)`, 'money', (row) => payoutRupees(head(row).total), W_MONEY),
        ...slabColumns(holders, partOf),
        /* "If store sale reaches 80%": the head's incentive then (today's
           head plus that condition's change to it), today's head when the
           condition does not move it. */
        ...gateColumns(holders, key, head),
        ...nextColumns(holders, partOf, nextHeader(holders, key, label)),
    ];
    return { label, columns, entries: holders, top: possibilityTop(holders, ctx.why) };
};

/* The RSO Kitty: the month's figures, then either the one cycle (K = 1, or
   the monthly figure while the cycles resync) or one group of columns per
   cycle P1…Pk; the possibility of the running cycle only (owner 13:35: "agar
   cycle nikl gya to usko mt cherdo"). */
const kittySheet = (def, holders, ctx) => {
    const key = def.key;
    const head = (row) => row.heads[key];
    const cycles = (row) => list(head(row).periods).length > 0;
    const oneRows = holders.filter((row) => !cycles(row));
    const cycleRows = holders.filter(cycles);
    const partOf = (row) => (cycles(row) ? null : monthPart(row, key));
    const columns = [
        ...ctx.whoColumns,
        column('Month target (₹)', 'money', (row) => targetCell(head(row)), W_MONEY),
        column('New Value (₹)', 'money', (row) => whole(head(row).actual), W_MONEY),
        column('Ach %', 'pct', (row) => num(head(row).achievement_pct), W_PCT),
        column('Net (₹)', 'money', (row) => whole(head(row).net_value), W_MONEY),
        column('Condition', 'text', (row) => textCell(payoutConditionText(head(row), key, row.showrooms))),
        /* Review 22-Oct-2026: the warnings the page shows under Kitty (period
           data still syncing; the cycles' net not the month's: check before
           finalizing) were lost with the Details sheet. One short Note,
           only when someone has one. */
        ...(holders.some((row) => kittyNote(head(row))) ? [column('Note', 'text', (row) => kittyNote(head(row)), W_NOTE)] : []),
    ];
    if (oneRows.length) {
        /* The cut in its own column, as a minus, so Kitty pay + Cut = Kitty
           incentive (the owner's October file: "pay ₹960 − cut ₹100"), to the
           rupee or, where whole rupees would miss by one, to the paisa. */
        const cutOf = (row) => {
            const cut = head(row).negative_cut;
            if (!known(cut)) return null;
            return Number(cut) > 0 ? -Number(cut) : 0;
        };
        const parts = (row) => addingUp([head(row).pay, cutOf(row)], head(row).total);
        columns.push(...slabNowColumns(oneRows, (row) => (cycles(row) ? { known: true, text: null } : slabNow(head(row), partOf(row)))),
            column('Kitty pay (₹)', 'money', (row) => (cycles(row) ? null : parts(row)[0]), W_MONEY));
        if (oneRows.some((row) => Number(head(row).negative_cut) > 0)) {
            columns.push(column('Cut (₹)', 'money', (row) => (cycles(row) ? null : parts(row)[1]), W_MONEY));
        }
    }
    if (cycleRows.length) {
        const nos = [...new Set(cycleRows.flatMap((row) => list(head(row).periods).map((period) => Number(period.no))))]
            .filter(Number.isFinite).sort((a, b) => a - b);
        const carries = cycleRows.some((row) => payoutKittyCarries(head(row)));
        const nets = cycleRows.some((row) => !payoutKittyCarries(head(row)));
        const premature = cycleRows.some((row) => list(head(row).periods).some((period) => known(period.premature)));
        const hasFigures = (item) => item && !item.not_started && !item.sync_pending && !item.not_trading;
        /* Each cycle's Pays add up to the Kitty incentive (a cycle not
           started pays nothing yet), to the rupee or to the paisa. */
        const pays = (row) => {
            const periods = list(head(row).periods);
            const cells = addingUp(periods.map((item) => hasFigures(item) ? item.total : null), head(row).total);
            return new Map(periods.map((item, index) => [Number(item.no), cells[index]]));
        };
        for (const no of nos) {
            const P = `P${no}`;
            const period = (row) => list(head(row).periods).find((item) => Number(item.no) === no) || null;
            const reported = (row) => { const item = period(row); return hasFigures(item) ? item : null; };
            const carry = (row) => payoutKittyCarries(head(row));
            const target = (row) => {
                const item = period(row);
                return item?.not_trading || (head(row).target_blank && item?.sync_pending) ? null : whole(item?.target);
            };
            columns.push(column(`${P} Target (₹)`, 'money', target, W_MONEY),
                column(`${P} New Value (₹)`, 'money', (row) => whole(reported(row)?.actual), W_MONEY),
                column(`${P} Ach %`, 'pct', (row) => num(reported(row)?.achievement_pct), W_PCT));
            if (premature) columns.push(column(`${P} PreMature (₹)`, 'money', (row) => whole(reported(row)?.premature), W_MONEY));
            if (carries) {
                columns.push(column(`${P} Old Cycle Premature (₹)`, 'money', (row) => (carry(row) ? whole(reported(row)?.carry_in) : null), W_MONEY),
                    column(`${P} Final Value (₹)`, 'money', (row) => (carry(row) ? whole(reported(row)?.final_value) : null), W_MONEY));
            }
            if (nets) columns.push(column(`${P} Net (₹)`, 'money', (row) => (carry(row) ? null : whole(reported(row)?.net_value)), W_MONEY));
            columns.push(column(`${P} Slab`, 'text', (row) => cycleSlabText(head(row), period(row)), W_SLAB),
                column(`${P} Pays (₹)`, 'money', (row) => pays(row).get(no) ?? null, W_MONEY));
        }
    }
    columns.push(column(`${def.label} incentive (₹)`, 'money', (row) => payoutRupees(head(row).total), W_MONEY),
        ...slabColumns(holders, partOf),
        /* A month-level condition moves the whole Kitty head (every cycle of
           the month, today's rule): the Kitty incentive then. */
        ...gateColumns(holders, key, head),
        ...nextColumns(holders, partOf, 'Next slab: add Kitty (₹)'));
    /* The running cycle's next slab, named by its number (one month has one
       running cycle; rows that disagree read "Running cycle"). */
    const runningOf = (row) => (cycles(row) ? runningPart(row, key) : null);
    const running = [...new Set(cycleRows.map((row) => runningOf(row)?.period?.no).filter((no) => no != null).map(Number))];
    if (running.length) {
        const name = running.length === 1 ? `P${running[0]} next slab` : 'Running cycle next slab';
        columns.push(...nextColumns(cycleRows, runningOf, `${name}: add Kitty (₹)`, name));
    }
    return { label: def.label, columns, entries: holders, top: possibilityTop(holders, ctx.why) };
};

/* Kitty on bill: one row per bill. Which figures a bill qualified on is the
   month's method (targetEditorModel's billMethod): by upsell % (SLS and the
   upsell), by a multiple of SLS (SLS and the times), or by Kitty share (the
   Kitty and its share of the bill, or of its MRP). */
const BILL_CLASS = { diamond: 'Diamond', antique: 'Antique', gold_plain: 'Gold Plain' };
const billClass = (key) => (key === null || key === undefined || String(key).trim() === '' ? null : BILL_CLASS[key] || String(key).replace(/_/g, ' ').trim());
const billMeasure = (head) => {
    if (head?.method === 'sls_upsell') return head.min_upsell_pct !== undefined ? 'upsell' : 'times';
    return head?.method === undefined || known(head?.min_share_pct) ? 'share' : null;
};
const billSheet = (def, holders, ctx) => {
    const head = (row) => row.heads[def.key];
    const measures = new Set(holders.map((row) => billMeasure(head(row))));
    const mrp = holders.some((row) => billMeasure(head(row)) === 'share' && head(row).base === 'mrp_with_tax');
    const entries = [];
    for (const row of holders) {
        for (const bill of (Array.isArray(head(row).list) ? head(row).list : [])) entries.push({ row, bill });
        /* The engine lists the first 100 bills; the rest are one line. */
        const { more } = payoutBillList(head(row), rs);
        if (more > 0) entries.push({ row, bill: null, more });
    }
    const bill = (entry) => entry.bill || {};
    const columns = [
        ...ctx.whoColumnsOf((entry) => entry.row),
        column('Bill no', 'text', (entry) => (entry.bill ? textCell(String(entry.bill.invno ?? '').trim()) : `+ ${entry.more} more bill${entry.more === 1 ? '' : 's'}`), W_SLAB),
        column('Bill showroom', 'text', (entry) => textCell(String(bill(entry).showroom ?? '').trim()), W_ROOM),
        column('Date', 'text', (entry) => (bill(entry).date ? dayText(bill(entry).date) : null), W_SLAB),
        column(mrp ? 'MRP (₹)' : 'Bill (₹)', 'money', (entry) => whole(bill(entry).bill_value), W_MONEY),
    ];
    if (measures.has('upsell') || measures.has('times')) columns.push(column('SLS (₹)', 'money', (entry) => whole(bill(entry).sls_amount), W_MONEY));
    if (measures.has('upsell')) columns.push(column('Upsell %', 'pct', (entry) => num(bill(entry).upsell_pct), W_PCT));
    if (measures.has('times')) columns.push(column('Times', 'number', (entry) => num(bill(entry).multiple), W_PCT));
    if (measures.has('share')) {
        columns.push(column('Kitty (₹)', 'money', (entry) => whole(bill(entry).kitty_amount), W_MONEY),
            column('Kitty share %', 'pct', (entry) => num(bill(entry).share_pct), W_PCT));
    }
    /* A bill sold by two or more RSOs is shared equally (owner 9-Oct-2026);
       the engine names how many only then. The share keeps its paise. */
    columns.push(column('Paid as', 'text', (entry) => billClass(bill(entry).paid_as), W_SLAB),
        column('RSOs on bill', 'number', (entry) => (entry.bill ? (known(entry.bill.rsos) && Number(entry.bill.rsos) > 1 ? Number(entry.bill.rsos) : 1) : null), W_PCT),
        column('Your share (₹)', 'money', (entry) => num(bill(entry).amount), W_MONEY));
    return { label: def.label, columns, entries, top: entries.length ? undefined : [[NO_BILL_TEXT]] };
};

/* Scoring: the score, the payout %, base and final, every parameter in the
   order first met (as the CSV), and what the incentive is at each scoring
   tier above today's. A parameter's actual and target in its own unit, as
   the panel reads them (scoringMetricDetail): a %, rupees, or a count. */
const paramKind = (param) => (Number(param.section) === 2 ? 'count' : isPercentageActual(param) ? 'pct' : 'rs');
const paramTarget = (param, kind) => {
    if (!param) return null;
    if (kind === 'count') return num(param.target);
    if (kind === 'pct') return num(param.target_pct);
    return known(param.base) && known(param.target_pct) ? whole(Number(param.base) * Number(param.target_pct) / 100) : null;
};
const scoringSheet = (people, ctx) => {
    const scored = people.filter((row) => list(row?.scoring?.params).length > 0);
    const unread = people.some(scorecardUnreadable);
    if (!scored.length && !unread) return null;
    const paramOf = (row, key) => list(row?.scoring?.params).find((param) => param.param_key === key) || null;
    const params = [];
    for (const row of scored) {
        for (const param of row.scoring.params) {
            if (!params.some((item) => item.key === param.param_key)) params.push({ key: param.param_key, label: param.label, kind: paramKind(param) });
        }
    }
    const columns = [
        ...ctx.whoColumns,
        column('Score %', 'pct', (row) => num(row.scoring?.total_score_pct), W_PCT),
        column('Payout %', 'pct', (row) => num(row.scoring?.payout_pct), W_PCT),
        column('Base incentive (₹)', 'money', (row) => payoutRupees(row.base_incentive ?? row.total), W_MONEY),
        column('Final incentive (₹)', 'money', (row) => payoutRupees(row.total), W_MONEY),
    ];
    for (const { key, label, kind } of params) {
        const unit = kind === 'pct' ? ' %' : kind === 'rs' ? ' (₹)' : '';
        const type = kind === 'pct' ? 'pct' : kind === 'rs' ? 'money' : 'number';
        columns.push(
            column(`${label} actual${unit}`, type, (row) => { const param = paramOf(row, key); return kind === 'rs' ? whole(param?.actual) : num(param?.actual); }, W_MONEY),
            column(`${label} target${unit}`, type, (row) => paramTarget(paramOf(row, key), kind), W_MONEY),
            column(`${label} ach %`, 'pct', (row) => num(paramOf(row, key)?.ach_pct), W_PCT),
            column(`${label} weight`, 'number', (row) => num(paramOf(row, key)?.weightage), W_PCT),
            column(`${label} score`, 'number', (row) => num(paramOf(row, key)?.score), W_PCT),
        );
        /* A score an admin typed (a manual number) says so. */
        if (scored.some((row) => paramOf(row, key)?.manual_score)) {
            columns.push(column(`${label} set by admin`, 'text', (row) => (paramOf(row, key)?.manual_score ? 'Yes' : null), W_PCT));
        }
    }
    const tiers = [];
    for (const row of scored) {
        for (const { tier } of scoreTiersAbove(payoutLiveWhatIf(row)?.score)) {
            const label = scoreTierLabel(tier);
            if (!tiers.some((item) => item.label === label)) tiers.push({ label, from: Number(tier.from_pct), payout: Number(tier.payout_pct) });
        }
    }
    tiers.sort((a, b) => a.from - b.from || a.payout - b.payout);
    for (const { label } of tiers) {
        columns.push(column(`${label} (₹)`, 'money', (row) => {
            const hit = scoreTiersAbove(payoutLiveWhatIf(row)?.score).find(({ tier }) => scoreTierLabel(tier) === label);
            return hit ? whole(hit.tier.total) : null;
        }, W_WHAT));
    }
    return { label: 'Scoring', columns, entries: scored, top: unread ? [[SCORECARD_UNREAD_TEXT]] : possibilityTop(scored, ctx.why) };
};

/** The sheets of "Download Excel", for buildXlsx, from exactly what the
 *  page has: the payout rows on screen, the tab's heads (`headDefs`), the
 *  heads the CSV uses (`csvHeadDefs`: the page drops Kitty on bill in a
 *  month without the rule), the CSV's report meta, whether the month on
 *  screen is a finalized snapshot, whether this viewer has "View live" (an
 *  admin: `canViewLive`), and whether the month is over (`monthOver`), for
 *  the words saying why the possibility is empty.
 *  In order: Report info · Payout · one sheet per head of the tab that
 *  someone has (RSO: Diamond, Antique - PJWS, Kitty, Collection, then Kitty
 *  on bill; staff: Sale, Diamond, Antique - PJWS, Kitty) · Scoring (when
 *  scored) · What you could get. Every head sheet freezes its header and
 *  Emp Code / Name / Showroom. "What you could get" is worded by the same
 *  code as the page's box (payoutCouldGet). */
export const payoutWorkbookSheets = ({
    rows = [], headDefs = [], csvHeadDefs = headDefs, meta = {}, unit = '', isRso = true, finalized = false, canViewLive = false, monthOver = false,
} = {}) => {
    const people = Array.isArray(rows) ? rows : [];
    /* The staff tabs' heads read the showroom's figures (no RSO tab has Sale). */
    const staff = isRso === false || headDefs.some((def) => def.key === 'sale');
    const { columns: payoutColumns } = payoutReportColumns({ rows: people, headDefs: csvHeadDefs });
    /* Emp code, name and showroom exactly as the CSV writes them. */
    const showroomOf = (row) => payoutColumns[2].format(row.branch_code, row);
    const who = (row) => [textCell(row.emp_code), textCell(row.name), textCell(showroomOf(row))];
    const whoColumnsOf = (rowOf) => [
        column('Emp Code', 'text', (entry) => textCell(rowOf(entry).emp_code), W_CODE),
        column('Name', 'text', (entry) => textCell(rowOf(entry).name), W_NAME),
        column('Showroom', 'text', (entry) => textCell(showroomOf(rowOf(entry))), W_ROOM),
    ];
    const whoColumns = () => whoColumnsOf((row) => row).map(({ header, type, width }) => ({ header, type, width }));
    const ctx = {
        whoColumns: whoColumnsOf((row) => row),
        whoColumnsOf,
        why: payoutPossibilityMissingText({ rows: people, finalized, canViewLive, monthOver }),
    };

    /* Payout: the CSV's columns and values, cell for cell. */
    const payoutCell = (col, row) => {
        const raw = col.key.split('.').reduce((value, key) => (value == null ? value : value[key]), row);
        const value = col.format ? col.format(raw, row) : raw;
        if (value === null || value === undefined || value === '') return null;
        if (col.type === 'text') return String(value);
        return typeof value === 'number' ? value : (known(value) ? Number(value) : String(value));
    };
    const payout = {
        name: 'Payout',
        columns: payoutColumns.map((col) => ({ header: col.label, type: col.type || 'number' })),
        rows: people.map((row) => payoutColumns.map((col) => payoutCell(col, row))),
    };

    /* One sheet per head the tab has, when someone has it; Kitty on bill
       after the per-person heads (one row per bill); special tags have no
       sheet (they are in Payout and paid as shown). */
    const built = [];
    for (const def of headDefs) {
        if (def.key === 'kitty_bill' || def.key === 'special_other') continue;
        const holders = people.filter((row) => isHead(row?.heads?.[def.key]));
        if (!holders.length) continue;
        built.push(!staff && def.key === 'kitty' ? kittySheet(def, holders, ctx) : slabHeadSheet(def, holders, ctx, staff));
    }
    const billDef = headDefs.find((def) => def.key === 'kitty_bill');
    const billHolders = billDef ? people.filter((row) => isHead(row?.heads?.kitty_bill)) : [];
    if (billHolders.length) built.push(billSheet(billDef, billHolders, ctx));
    const scoring = scoringSheet(people, ctx);
    if (scoring) built.push(scoring);
    const taken = new Set(['report info', 'payout', 'what you could get', 'history']);
    const headSheets = built.map(({ label, columns, entries, top }) => {
        const base = sheetNameOf(label);
        let name = base;
        for (let copy = 2; taken.has(name.toLowerCase()); copy += 1) name = `${base.slice(0, 31 - ` (${copy})`.length).trim()} (${copy})`;
        taken.add(name.toLowerCase());
        return {
            name,
            columns: columns.map(({ header, type, width }) => ({ header, type, ...(width ? { width } : {}) })),
            rows: entries.map((entry) => columns.map((item) => item.cell(entry))),
            ...(top ? { top } : {}),
            freezeCols: 3,
        };
    });

    /* What you could get (round 2, unchanged): one row per person, Now and
       one column per line of the box, in the box's order (each condition as
       first met across the people, every condition at once, every head at
       its top slab, each scoring tier, the top slab with the best score);
       blank where a line does not apply to that person. Whole rupees, as on
       the page. */
    const why = payoutWhatIfMissingText({ rows: people, finalized, canViewLive, monthOver });
    const first = people.map(payoutLiveWhatIf).find(Boolean);
    const top = first ? [[PAYOUT_WHAT_IF_NOTE], [`As of ${dayText(first.as_of)}`]] : undefined;
    const boxes = people.map((row) => ({ row, box: payoutCouldGet(row), live: Boolean(payoutLiveWhatIf(row)) }));
    const lineColumns = [];
    for (const { box } of boxes) {
        for (const line of box?.lines || []) {
            if (!lineColumns.some((item) => item.name === line.column)) lineColumns.push({ name: line.column, group: line.group, at: lineColumns.length });
        }
    }
    lineColumns.sort((a, b) => a.group - b.group || a.at - b.at);
    const could = {
        name: 'What you could get',
        columns: [...whoColumns(), { header: 'Now (₹)', type: 'money', width: 14 },
            ...lineColumns.map((item) => ({ header: `${item.name} (₹)`, type: 'money', width: Math.max(14, Math.min(40, item.name.length + 6)) }))],
        rows: [],
        ...(top ? { top } : {}),
    };
    if (why) could.rows.push([why]);
    else {
        for (const { row, box, live } of boxes) {
            if (!live) {
                could.rows.push([...who(row), NOT_CHECKED]);
                continue;
            }
            const byColumn = new Map((box?.lines || []).map((line) => [line.column, line.total]));
            could.rows.push([...who(row), whole(row.total), ...lineColumns.map((item) => (byColumn.has(item.name) ? byColumn.get(item.name) : null))]);
        }
        if (!could.rows.length) could.rows.push([`Nothing more to reach for any ${unit || (isRso ? 'RSO' : 'person')}.`]);
    }

    const sheetNames = [payout.name, ...headSheets.map((sheet) => sheet.name), could.name];
    return [
        { name: 'Report info', columns: [{ header: 'Field', type: 'text', width: 30 }, { header: 'Value', type: 'text', wrap: true, width: 100 }], rows: payoutReportInfoRows(meta, people.length, sheetNames) },
        payout,
        ...headSheets,
        could,
    ];
};
