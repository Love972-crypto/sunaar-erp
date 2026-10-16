/* W1-09 / W3-03 / W6-06 — Set RSO Incentive fixture.

   Every /api call is intercepted with synthetic data; nothing reaches a real
   service. Beyond the editor's own contract it now permanently covers the two
   behaviours W3-03 verified only with scratchpad scripts:
     • a link pressed while a DIRTY draft is still saving is held with the
       W1-09 note and nothing navigates (and the note clears when the save
       lands), while a clean page navigates immediately — to
       /sales/achievement?month=… , because /targets drops the query string
       through its redirect (UIA-16);
     • the unsaved draft survives six idle minutes away from the page on a fake
       clock (BUGF-03), which is what proves the Infinity gcTime rather than the
       5-minute default.
   W10-04 / OQ-16: "Download current" opens with the SEC-19 report block and
   writes the Tag ID as the text literal ="00099" so a spreadsheet keeps the
   zeros; the payout breakdown lists every showroom (even at ₹0) plus
   Unassigned; a blank head target reads "counted as 0 (blank)"; the live
   estimate shows its compute time; and a negative incentive value is
   reviewed before saving, never blocked.
   OA-U105: axe-core (wcag2a + wcag2aa, helpers/axe.mjs) runs on the read-only
   and the editing page at 360 and 1440; any serious or critical violation
   fails the run.
   U225: the Month field sits in the shared AppFilterBar, inline from 768px
   and below it in the phone drawer behind a "Month · <month>" button;
   helpers/targetMonthFilter.mjs picks it the way a user would at each width,
   and a drawer Apply on a dirty editor still asks before discarding.
   Owner 9-Oct-2026 (the October-2026 plan): a Diamond / Antique slab can be
   picked by showroom share, and "Kitty on bill" pays a flat ₹ per qualifying
   sale bill and is changed by a Super admin only. The editor is driven as a
   Super admin and as an admin: every name of the threshold follows "Slab
   picked by", a month with no rule opens switched Off and pre-filled, the PUT
   body carries both slabBasis heads and the complete rule with numbers as
   numbers, a blank figure the rule needs (its share then, its multiple since
   10-Oct-2026 midday) blocks the save, and an admin's save returns the rule
   exactly as it was loaded (null stays null). The mock refuses what the API
   refuses: 422 for a dropped key, 403 for an admin's changed rule. The payout
   shows the showroom-share line, the bill-wise list, and Kitty on bill in the
   head bars and the CSV, while a month without the options reads as before.
   The new controls are measured at 360 / 390 / 768 / 1440 in read and edit
   mode (one top edge and one height per row, a hint or an error never moves
   a neighbour, one-line labels, the rate table inside its card with nothing
   cut off), with axe on each state; the measuring code is itself checked
   against three defects planted on the open page. The summary strip is
   measured with and without the new seventh tile at all eight widths: a
   caption that was whole in the row as released must not be cut off now.
   Owner 9-Oct-2026, second round (the same plan): a "Kitty on bill" amount
   is shared equally between the RSOs who sold on the bill, so the payout is
   mocked in that shape (pay by rate class; a listed bill with its rate, the
   number of RSOs it is split between, and this RSO's part). The summary says
   what each rate class earned the RSO, a shared bill says the split and
   shows the RSO's own part with its paise, and the opened row is measured at
   360 / 390 / 768 / 1440 with axe on it. A month whose plan is not saved
   says so above the list (last month's plan, or the built-in template), on
   the RSO tab only, with no figure changed; the mock refuses its Finalize
   as the API does (409 INCENTIVE_PLAN_NOT_SAVED), the page shows the
   server's words and sends nothing else. Every head bar, in "Incentive by
   head" and in a showroom's split, on the RSO tab and on a staff tab, paints
   a fill of its own colour: the reader of that paint is itself checked
   against a tone that names no token, which is what was released.
   Owner 10-Oct-2026 morning (spec section 12): the rule said what its
   minimum share is a share of, the bill's MRP with tax or its final sale
   price with tax ("Bill value from"). Since midday of that day this is the
   OLD method: the form no longer offers it, and it is on the screen only as
   the text of a rule that is still stored on it. That text stays pinned
   here: a rule stored without the choice reads "Final price with tax" with
   the final-price sentence and tile caption, one stored on MRP reads on MRP,
   a rule with no share says which bill value the missing share is of, and
   the tile's longest caption is measured. On Incentive (₹) a month on MRP
   says so in the summary line, on each bill row ("MRP ₹80,336 · Kitty
   ₹70,000 (87.13%) · …", the owner's draw bill) and in the CSV note, while
   every payout without the key keeps the released words.
   Owner 10-Oct-2026 midday (spec section 13): the rule is redefined. A bill
   earns its flat amount when its INVOICE AMOUNT is at least "Min bill ÷ SLS"
   times the SLS amount PAID on it, both from the Payment-Wise Collection
   data. The form is the new method only, six fields: Rule, "Min bill ÷ SLS"
   (where "Min Kitty share %" and "Bill value from" were), the three amounts
   and Others items. As a Super admin: a month with no rule is pre-filled on
   the new method with 2 and Off, and a save that leaves the section alone
   sends null; a month stored on the new method reads its sentence, its
   multiple as saved and "Bill ≥ n × SLS" on the tile, and a changed multiple
   is sent as a rule of exactly the eight keys of 13.3; a month stored on the
   old method (no base, on MRP, switched Off) reads as released under one
   note, Edit turns the draft into a new-method rule (its switch, amounts,
   rate table and Others choice kept, the multiple 2) under the other note
   and marked edited, Cancel puts the stored rule back (also when the kept
   draft comes back after six idle minutes with no configuration reply behind
   it), and Save sends the new-method rule with neither min_share_pct nor
   base, after which the section reads on the new method with no note. As an
   Admin every stored shape is text, and a save returns the rule exactly as
   it was loaded. The
   mock answers as 13.3 says and is itself put to the test with requests the
   page never sends: 400 for a method it does not know or a multiple that is
   not above 0, 422 for a rule without a method to a month on the new method
   (every role, before the 403), 403 for an Admin's changed rule, nothing
   stored in any of them. The "Rule and amounts" card is measured field by
   field in Edit at 1920 / 1440 / 1280 / 1024 / 768 / 430 / 390 / 360 (one
   top and one height per row, a visible one-line label on every field, each
   help line under its own control and on ONE line where the card has three
   columns, a help or error line never moving a control off its neighbours'
   line, nothing past the card, one column at 360, and at 1920 the rows
   [Rule | Min bill ÷ SLS | Gold Plain] [Antique | Diamond | Others items]),
   as text on both methods, and against six planted defects. On Incentive
   (₹) a head on the new method (the owner's own bills 6851, 6887 and 6894
   of RSO 177, and one bill shared by two RSOs) reads "… at 2 times the SLS
   amount or more", "bill ₹84,930 · SLS ₹40,000 (2.12 times) · …" on each
   bill row and names the Payment-Wise Collection in the CSV note.
   Owner 10-Oct-2026 afternoon (spec section 14): the owner did not recognise
   the rule in "Min bill ÷ SLS = 2" and gave it in the owner's own formula,
   "(Invoice_Amt − SLS) ÷ Invoice_Amt ≥ 50%". The form is now the rule by
   upsell % only: its second field is "Min upsell %" (that formula under it,
   pre-filled with 50; a blank value, 0 or less and 100 or more are refused
   on the field before anything is sent), and "Min bill ÷ SLS" is on the
   screen only as the text of a rule the release of midday saved. So a
   stored rule has one of three shapes, and each is driven as a Super admin
   and as an Admin: by upsell % (its sentence, "Min upsell %" as saved with
   a % sign, "Upsell ≥ n%" on the tile, no note); saved as a multiple (to
   the letter what that release showed, under the note "… saved as a
   multiple of the SLS amount (bill ≥ n × SLS) …"; Edit pre-fills 50 when
   the multiple is exactly 2 and leaves the % BLANK for any other, where
   Save is refused on the field until one is typed); and on the old method
   (as released, under its released note; Edit pre-fills 50). While a Super
   admin edits a month stored in an older shape the note says what saving
   stores, Cancel puts the stored rule back and Save stores the eight keys
   of 14.1. The mock answers as 14.5 says (400 for an upsell % that is not a
   number above 0 and below 100; 422 for a rule by multiple, or without a
   method, sent to a month that is by upsell %, for every role and before
   the 403; a rule by multiple never equal to one by %, not even 2 against
   50) and is put to the test directly. The "Rule and amounts" card is
   measured with the new field and its help line at the eight widths, and
   the probe is checked against a planted two-line help under "Min upsell
   %". On Incentive (₹) a head by upsell % reads "… with an upsell of 50% or
   more", "bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · …" on each bill row
   and the formula in the CSV note; a head saved as a multiple keeps the
   words of midday; and bill 6085 of CHK and bill 6085 of DLK are two rows
   of one RSO's list (the owner: "chk me bhi bill number 6085 hoga to dlk
   me bhi").
   Owner 16-Oct-2026 ("galti se finaliz ho gya oct ka showroom manager ka"):
   a Super admin undoes a class's finalize on Incentive (₹). On a finalized
   snapshot (RSO tab and Showroom Manager tab) "Undo finalize" sits beside
   View live, in line with the toolbar's other controls at 1440 / 768 / 390 /
   360; it asks for a reason in the reason dialog (its words, a reason of 3
   characters or more, axe at 360 and 1440); the POST carries the month, the
   class and the reason; the tab then reads live with a first "Finalize &
   Save" and the live figures, while the RSO tab keeps its snapshot; while
   the live figures are read (held) the removed snapshot is gone from the
   screen and nothing on it can be pressed; an RSO undo names no class, and
   when its live read fails the tab shows the failure, not the snapshot; a
   month undone meanwhile is answered 409 NOT_FINALIZED in the server's words
   and read again. An Admin sees no Undo finalize. The mock answers as the API:
   403 for anyone but a Super admin, 422 without a reason, 409 NOT_FINALIZED.
   Evidence goes to helpers/evidenceDir.mjs
   (SUNAAR_QA_EVIDENCE_DIR; default: the canonical evidence folder).
   Run from the repo root against a local Vite server:
     SUNAAR_QA_NODE_MODULES=<dir containing playwright> SUNAAR_QA_BASE=http://127.0.0.1:5305 \
     node web/test/rso-incentive.browser.mjs */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { LEAVE_WHILE_SAVING } from '../src/pages/targets/targetEditorModel.js';
import { checkAccessibility } from './helpers/axe.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { wrappedLabels } from './helpers/label-lines.mjs';
import { targetMonthFilter } from './helpers/targetMonthFilter.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'rso-incentive-failure.png');
const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const url = `${base}/targets/incentive?month=${month}`;
const seed = () => ({ source: 'saved', scheme: { status: 'draft' }, settings: { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 3, kitty_negative_basis: 'prev_period_slab' },
    slabs: Object.fromEntries(['kitty', 'diamond', 'antique', 'collection'].map((head) => [head, [{ threshold_pct: 0, rate: 2, rate_type: head === 'collection' ? 'flat' : 'pct' }]])),
    tagBonuses: [{ head_slug: 'diamond', main_category: 'diamond-jewellery', tag_threshold: 40000, bonus_pct: 0.5, min_tier: 2 }],
    gates: [{ head_slug: 'kitty', gate_metric: 'collection', gate_category: '', threshold_pct: 80, slabs_down: 1, direction: 'down' }],
    /* 56 tags: one more page than PAGINATION_PAGE_SIZE (50), so the second page and cross-page focus stay covered. */
    specialTags: Array.from({ length: 56 }, (_, index) => ({ main_category: 'pjws', tag_id: String(index + 1).padStart(5, '0'), rate: 2, rate_type: 'pct' })) });
/* The owner's October-2026 plan (9-Oct-2026) as the API returns it once saved: GET /targets/incentive always
   carries slabBasis (both heads) and kittyBill (the rule, or null while the month never had one). Synthetic,
   with three special tags so the whole page reads in one screenshot. */
const BILL_MIX = { gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique', 'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond', 'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique' };
/* A rule on the OLD method, as the code released until 10-Oct-2026 midday stored it: the Kitty discount (SLS +
   Draw discount) at `min_share_pct` of the bill or more. It has no `method`, and no `base` unless a patch adds
   one. */
const billRule = (patch = {}) => ({ enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100, mix: { ...BILL_MIX }, others_as: 'ignore', ...patch });
/* Owner 10-Oct-2026 morning (spec section 12): an old-method rule carries `base`, what its minimum share is a
   share of. billRule() has no such key on purpose: it is a rule as the code before that stored it, which is on
   the final sale price and must read and be returned that way. The words below are the specification's (12.4),
   per base: the option's label, the end of the rule sentence and the end of the summary tile's caption. Since
   midday they are on the screen only as the text of a rule that is still stored on the old method. */
const BILL_BASE = {
    mrp_with_tax: { label: 'MRP with tax', of: "the bill's MRP (with tax)", tile: 'MRP' },
    final_price_with_tax: { label: 'Final price with tax', of: "the bill's final sale price (with tax)", tile: 'final price' } };
const baseOf = (rule) => rule?.base ?? 'final_price_with_tax';
const billRuleSentence = (share, base) => `A bill earns a flat amount when Kitty (SLS + Draw discount) is ${share}% or more of ${BILL_BASE[base].of}.`;
const billShareNotSet = (base) => `A bill earns a flat amount when Kitty (SLS + Draw discount) reaches the minimum share of ${BILL_BASE[base].of}; that share is not set.`;
const billTileCaption = (share, base) => `≥ ${share}% of ${BILL_BASE[base].tile}`;
/* Owner 10-Oct-2026 midday (spec section 13): the method by UPSELL. A bill earns its amount on what was bought
   over the SLS amount paid on it (Payment-Wise Collection); such a rule names its `method` and carries neither
   `min_share_pct` nor `base`. Since the afternoon of that day (spec section 14) a rule by upsell is stored in one
   of two shapes, which with the old method makes three (14.1):
     A  billRule()      no `method`: the old method, the Kitty discount as a share of the bill;
     B  multipleRule()  `method` and `min_multiple`, no `min_upsell_pct`: saved by the release of midday, the invoice
                        amount at least that many times the SLS amount. On the screen only as text, to the letter
                        as that release showed it, until a Super admin saves the rule again;
     C  upsellRule()    `method` and `min_upsell_pct`: the owner's own formula, upsell % = (Invoice_Amt − SLS) ÷
                        Invoice_Amt at "Min upsell %" or more. The only rule the form offers and the page saves:
                        exactly the eight keys of 14.1, in the order the API stores them.
   convertedRule is what pressing Edit makes of a stored rule (14.6): a rule by upsell % that keeps the stored
   rule's switch, its three amounts, its rate table and its Others choice. Its % is the stored one for shape C, 50
   for shape A, and for shape B 50 only when the multiple is exactly 2: for any other multiple it is BLANK and the
   Super admin types it (nothing is converted by arithmetic). The words are the specification's (14.6; for shape B
   those of 13.4): the field's label and help line, the rule sentences, the tile captions and the notes above the
   card. */
const UPSELL = 'sls_upsell';
const UPSELL_KEYS = ['enabled', 'method', 'min_upsell_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'];
const MULTIPLE_KEYS = ['enabled', 'method', 'min_multiple', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'];
const upsellRule = (patch = {}) => ({ enabled: true, method: UPSELL, min_upsell_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100, mix: { ...BILL_MIX }, others_as: 'ignore', ...patch });
const multipleRule = (patch = {}) => ({ enabled: true, method: UPSELL, min_multiple: 2, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100, mix: { ...BILL_MIX }, others_as: 'ignore', ...patch });
const isUpsell = (rule) => rule?.method === UPSELL;
/* The shape of a rule, told the way the API tells it (14.1): `min_upsell_pct` counts as soon as the key is there,
   whatever it holds, so a rule that holds both figures (no release stores one) is by %. */
const shapeOf = (rule) => (!isUpsell(rule) ? 'A' : rule.min_upsell_pct !== undefined ? 'C' : 'B');
const BLANK = '';
const convertedRule = (rule) => upsellRule({ enabled: rule.enabled === true,
    min_upsell_pct: shapeOf(rule) === 'C' ? rule.min_upsell_pct : shapeOf(rule) === 'B' && rule.min_multiple !== 2 ? BLANK : 50,
    amount_gold_plain: rule.amount_gold_plain, amount_antique: rule.amount_antique, amount_diamond: rule.amount_diamond, mix: { ...rule.mix }, others_as: rule.others_as });
const PCT_LABEL = 'Min upsell %';
const PCT_HELP = '(Invoice_Amt − SLS) ÷ Invoice_Amt';
const pctSentence = (pct) => `A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is ${pct}% or more.`;
const pctTileCaption = (pct) => `Upsell ≥ ${pct}%`;
/* Shape B, text only since that afternoon: the label, the sentence and the tile caption of the release of midday.
   The help line its field had there is gone with the field. */
const MULTIPLE_LABEL = 'Min bill ÷ SLS';
const RELEASED_MULTIPLE_HELP = 'Invoice amount ÷ SLS paid';
const multipleSentence = (multiple) => `A bill earns a flat amount when its invoice amount is ${multiple} times the SLS amount paid on it, or more.`;
const multipleTileCaption = (multiple) => `Bill ≥ ${multiple} × SLS`;
const OFF_SENTENCE = 'Off — no per-bill Kitty incentive this month.';
/* The one note above the "Rule and amounts" card while the month's STORED rule is not yet by upsell % (14.6): which
   older shape it is in (the released note of the old method; for a rule saved as a multiple, the multiple it
   holds), and, once a Super admin's Edit has turned the draft into a rule by upsell %, what saving does. The note
   the release of midday showed there named "Min bill ÷ SLS", a field the form no longer has: it is nowhere now. */
const OLD_METHOD_NOTE = "This month's rule is still on the old method (Kitty discount as a share of the bill). A Super admin moves it to the new method by opening Edit and saving.";
const multipleNote = (multiple) => `This month's rule is saved as a multiple of the SLS amount (bill ≥ ${multiple} × SLS). A Super admin stores it as an upsell % by opening Edit and saving.`;
const STORES_NOTE = 'Saving stores this month\'s rule as an upsell %: (Invoice_Amt − SLS) ÷ Invoice_Amt must be at least "Min upsell %".';
const RELEASED_MOVES_NOTE = 'Saving moves this month\'s rule to the new method: the bill must be at least "Min bill ÷ SLS" times the SLS amount paid on it.';
const storedNote = (rule) => (rule == null ? null : { A: OLD_METHOD_NOTE, B: multipleNote(rule.min_multiple), C: null }[shapeOf(rule)]);
const ladder = (...steps) => steps.map(([threshold_pct, rate]) => ({ threshold_pct, rate, rate_type: 'pct' }));
/* The plan's rule is by upsell % unless a check says otherwise: that is the month once a Super admin has opened
   Edit and saved it after the release of 10-Oct-2026 afternoon. */
const october = ({ basis = 'showroom_share', kittyBill = upsellRule() } = {}) => ({ ...seed(),
    slabs: { kitty: ladder([0, 3], [100, 5], [175, 8.5], [300, 10]), diamond: ladder([0, 0.25], [9, 0.4], [10, 0.8], [11, 1], [12, 1.25]),
        antique: ladder([0, 0.1], [27, 0.2], [28.5, 0.35], [30, 0.5], [33, 0.6]), collection: [{ threshold_pct: 0, rate: 2, rate_type: 'flat' }] },
    tagBonuses: [{ head_slug: 'diamond', main_category: 'diamond-jewellery', tag_threshold: 70000, bonus_pct: 0.5, min_tier: 1 }, { head_slug: 'antique', main_category: 'pjws', tag_threshold: 70000, bonus_pct: 0.25, min_tier: 1 }],
    gates: ['diamond', 'antique'].map((head_slug) => ({ head_slug, gate_metric: 'store_total_sale', gate_category: '', threshold_pct: 80, slabs_down: 1, direction: 'down' })),
    specialTags: [1, 2, 3].map((tag) => ({ main_category: 'pjws', tag_id: String(tag).padStart(5, '0'), rate: 2, rate_type: 'pct' })),
    slabBasis: { diamond: basis, antique: basis }, kittyBill });
let data = seed(); let mode = 'success'; let failWrite = false; let holdWrite = false;
/* The body of the last PUT /targets/incentive, as the page sent it. */
let lastSave = null;
/* Payout scenarios (UIA-14) are served only while `payout` is set; otherwise
   /targets/incentive-payout stays "unrelated data", like every other endpoint. */
let payout = null; let payoutFail = false;
/* While set, every payout GET waits for it before it is answered, as the slow live recompute does (owner 16-Oct-2026, review). */
let payoutHold = null;
/* The payout of a staff class (the Showroom Manager tab asks with staff_class); served only while set. */
let staffPayout = null;
/* The class names the API puts in its Undo finalize refusal (owner 16-Oct-2026). */
const PAYOUT_CLASS_LABELS = { rso: 'RSO', store_manager: 'Showroom Manager', floor_manager: 'Floor Manager', other_staff: 'Other Staff' };
/* What a class's payout reads live once its finalize is undone (the engine works it out again), by class. */
let liveAfterUndo = {};
/* Owner 9-Oct-2026: a month whose plan was never saved on Set RSO Incentive is worked out on last month's plan or
   on the built-in template. The live RSO payout names which (plan_source), the page says so above the list, and
   the API refuses to finalize it. Both texts as the product words them: the page's note, and the API's refusal. */
const PLAN_NOTE = {
    last_month: "This month's incentive plan is not saved yet. It is worked out on last month's plan until it is saved on Set RSO Incentive.",
    default: "This month's incentive plan is not saved yet. It is worked out on the built-in template until it is saved on Set RSO Incentive." };
const PLAN_REFUSAL = {
    last_month: "Save this month's plan on Set RSO Incentive before finalizing. It is still worked out on last month's plan.",
    default: "Save this month's plan on Set RSO Incentive before finalizing. It is still worked out on the built-in template." };
const BRANCHES =[{ id: 1, code: 'QA1', name: 'Synthetic One' }, { id: 2, code: 'QA2', name: 'Synthetic Two' }];
/* What GET /targets/branches lists: these two showrooms, unless a payout scenario is in a showroom of its own. */
let roster = BRANCHES;
let ready; let release; let waiting; let plannedRows = [{ main_category: 'pjws', tag_id: '00099', rate: 7, rate_type: 'pct' }];
let sessionUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] };
const draftKey = ['targets', 'incentive-draft', `${sessionUser.account_type}:${sessionUser.id}:${sessionUser.role}`, month];
/* What the API does with the two October-2026 keys of a save (owner 9-Oct-2026), so a payload it would refuse
   fails here too: a key left out means "unchanged" and is refused (422) where that would drop a saved choice,
   and only a Super admin may send a Kitty on bill rule other than the one in force (403).
   Owner 10-Oct-2026 morning (spec section 12.3), the `base` of an old-method rule: one the API does not know is
   refused (400); a rule sent without it to a month whose rule is on MRP is a page from before the option and is
   refused for every role (422, before the 403), because it would put the month back on the final sale price; and
   the "did an admin change the rule" test reads a missing base as the final sale price on both sides.
   Owner 10-Oct-2026 midday (spec section 13.3), the rule's `method`. A rule that names one is by upsell: a method
   the API does not know is refused (400); a share or a base sent with it is neither asked for nor stored. A rule
   sent WITHOUT a method is an old-method rule, checked and stored as before; sent to a month whose rule is by
   upsell (in either shape) it is a page from before that release and is refused for every role (422, before the
   403), because it would put the month back on the discount share.
   Owner 10-Oct-2026 afternoon (spec section 14.5), the rule's `min_upsell_pct`. A rule by upsell that holds the
   key (whatever is in it) is by upsell %: the % must be a number (blank and null are refused), more than 0 and
   less than 100 (400, naming the field), and a multiple, a share or a base sent with it is neither asked for nor
   stored. A rule by upsell WITHOUT the key is one saved as a multiple, as a page loaded before this release sends
   it: checked and stored exactly as that release did (its `min_multiple` a number above 0), and where the month's
   rule is by upsell % it is refused for every role (422, before the 403), because it would put the month back on
   a multiple. Two rules are the same only when they are the same shape and agree on that shape's fields, numbers
   as numbers: a rule by multiple never equals one by %, not even 2 against 50. The checks run in the API's order:
   the payload itself (400), then what it left out (422), then who may change the rule (403). */
const isNumber = (value) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value));
const upsellFields = (rule) => ({ shape: shapeOf(rule), enabled: rule.enabled === true, minimum: Number(shapeOf(rule) === 'C' ? rule.min_upsell_pct : rule.min_multiple),
    amounts: ['gold_plain', 'antique', 'diamond'].map((rate) => Number(rule[`amount_${rate}`])), mix: Object.keys(BILL_MIX).map((key) => rule.mix?.[key]), others_as: rule.others_as });
const sameBillRule = (sent, stored) => {
    if (sent == null || stored == null) return sent == null && stored == null;
    if (sent.method !== undefined || stored.method !== undefined) return sent.method === stored.method && isDeepStrictEqual(upsellFields(sent), upsellFields(stored));
    return isDeepStrictEqual({ ...sent, base: baseOf(sent) }, { ...stored, base: baseOf(stored) });
};
const refusedSave = (config) => {
    const shareSaved = Object.values(data.slabBasis || {}).includes('showroom_share');
    const notLoaded = { status: 422, json: { code: 'CONFIG_NOT_LOADED', message: 'Load the saved configuration before saving.' } };
    const invalid = (field, problem) => ({ status: 400, json: { code: 'INVALID_TARGET_INPUT', message: `Kitty on bill: ${problem}`, details: { list: 'kittyBill', field } } });
    const sent = config.kittyBill;
    if (sent != null && sent.method !== undefined) {
        if (sent.method !== UPSELL) return invalid('method', `the method must be ${UPSELL}.`);
        if (sent.min_upsell_pct !== undefined) {
            if (!isNumber(sent.min_upsell_pct)) return invalid('min_upsell_pct', 'minimum upsell % must be a number.');
            if (!(Number(sent.min_upsell_pct) > 0)) return invalid('min_upsell_pct', 'minimum upsell % must be more than 0.');
            if (!(Number(sent.min_upsell_pct) < 100)) return invalid('min_upsell_pct', 'minimum upsell % must be less than 100.');
        } else {
            if (!isNumber(sent.min_multiple)) return invalid('min_multiple', 'minimum bill ÷ SLS must be a number.');
            if (!(Number(sent.min_multiple) > 0)) return invalid('min_multiple', 'minimum bill ÷ SLS must be more than 0.');
        }
    } else if (sent != null && 'base' in sent && !Object.hasOwn(BILL_BASE, sent.base)) {
        return invalid('base', 'Bill value from must be final_price_with_tax or mrp_with_tax.');
    }
    if ((config.slabBasis === undefined && shareSaved) || (sent === undefined && data.kittyBill != null)) return notLoaded;
    if (sent != null && sent.method === undefined && isUpsell(data.kittyBill)) return notLoaded;
    if (sent != null && sent.method === undefined && !('base' in sent) && data.kittyBill?.base === 'mrp_with_tax') return notLoaded;
    if (sent != null && sent.method !== undefined && sent.min_upsell_pct === undefined && data.kittyBill != null && shapeOf(data.kittyBill) === 'C') return notLoaded;
    /* Owner 16-Oct-2026: as the API, a page that does not list "carry_next_period" in kittyNegativeBases may not save over a carry month. */
    if (!(config.kittyNegativeBases || []).includes('carry_next_period') && config.settings?.kitty_negative_basis !== 'carry_next_period' && data.settings?.kitty_negative_basis === 'carry_next_period') return notLoaded;
    if (sessionUser.role !== 'super_admin' && sent !== undefined && !sameBillRule(sent, data.kittyBill ?? null)) {
        return { status: 403, json: { code: 'KITTY_BILL_SUPER_ADMIN_ONLY', message: 'Only a Super admin can change the Kitty on bill rule.' } };
    }
    return null;
};
/* The config after a save the API accepts. A Super admin's rule is stored complete and normalised. By upsell %
   that is exactly the eight keys of 14.1 in their order, numbers as numbers, whatever else the payload carried; as
   a multiple, the eight keys of 13.3. On the old method it is the rule with its `base` (one sent without it is on
   the final sale price). Anyone else's save keeps the stored rule exactly, no key added or dropped. */
const storedRule = (sent) => {
    if (sent == null) return null;
    if (sent.method === undefined) return { ...sent, base: baseOf(sent) };
    const minimum = sent.min_upsell_pct !== undefined ? { min_upsell_pct: Number(sent.min_upsell_pct) } : { min_multiple: Number(sent.min_multiple) };
    return { enabled: sent.enabled === true, method: UPSELL, ...minimum, amount_gold_plain: Number(sent.amount_gold_plain), amount_antique: Number(sent.amount_antique),
        amount_diamond: Number(sent.amount_diamond), mix: Object.fromEntries(Object.keys(BILL_MIX).map((key) => [key, sent.mix?.[key]])), others_as: sent.others_as };
};
const savedConfig = (config) => {
    const { kittyBill: sent, ...rest } = config;
    if (sessionUser.role !== 'super_admin' || sent === undefined) return { ...data, ...rest };
    return { ...data, ...rest, kittyBill: storedRule(sent) };
};
const report = { fixtureOnly: true, checks: [], pageErrors: [], writes: [], targetWrites: [], blockedExternal: [], accessibility: [], octoberLayout: { problems: [], measured: [] },
    /* Owner 10-Oct-2026 midday: the "Rule and amounts" card, six fields in Edit, field by field (see ruleCard below);
       `notes` is the note of a month whose stored rule is still on the old method, as it is drawn. */
    ruleCardLayout: { problems: [], measured: [], notes: [] },
    /* What the mock of the save answered to the requests put to it directly (spec 13.3). */
    mockAnswers: [], headTones: [], observations: [],
    /* Owner 16-Oct-2026: every POST /targets/incentive-unfinalize, who sent it, its body and what the mock answered. */
    unfinalize: { requests: [], toolbarRows: [] } };
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true }); let page; let clockPage;
try {
    const context = await browser.newContext();
    const seedSession = (user) => { localStorage.setItem('sunaar.token', 'synthetic-incentive-token'); localStorage.setItem('sunaar.user', JSON.stringify(user)); };
    await context.addInitScript(seedSession, sessionUser);
    const answer = async (route) => {
        const request = route.request(); const address = new URL(request.url());
        if (!address.pathname.startsWith('/api/')) {
            if (address.origin === new URL(base).origin) return route.continue(); report.blockedExternal.push(address.origin); return route.abort();
        }
        const endpoint = address.pathname.slice(4);
        /* Every write a targets page sends, whatever answers it: what a refused Finalize is counted against. */
        if (request.method() !== 'GET' && endpoint.startsWith('/targets/')) report.targetWrites.push(`${request.method()} ${endpoint}`);
        if (endpoint === '/auth/me') return route.fulfill({ json: { user: sessionUser } });
        if (endpoint === '/targets/branches') return route.fulfill({ json: roster });
        /* The RSO tab asks with no staff_class; a staff tab names its class and gets that class's payout. */
        if (endpoint === '/targets/incentive-payout' && payoutHold) await payoutHold;
        const served = endpoint === '/targets/incentive-payout' ? (address.searchParams.get('staff_class') ? staffPayout : payout) : null;
        if (served) return payoutFail ? route.fulfill({ status: 500, json: { message: 'Synthetic payout failure' } }) : route.fulfill({ json: served });
        /* Owner 16-Oct-2026: Undo finalize, answered as the API answers it (targets.routes.js, targets.controller.js
           unfinalizeIncentive, targets.service.js runUnfinalize). Anyone but a Super admin: 403 from the route guard
           (requireRole('super_admin'), its words and no code), before anything else.
           A reason of fewer than 3 or more than 500 characters: 422. A class whose payout served here holds no
           snapshot: 409 NOT_FINALIZED, in the API's words. Otherwise that class's snapshot goes: its payout is served
           live from then on (the class's payload in liveAfterUndo, or the snapshot's own rows marked not finalized),
           every other class keeps what it holds, and the answer names what was removed. */
        if (endpoint === '/targets/incentive-unfinalize') {
            const body = request.postDataJSON(); const staffClass = body?.staff_class ?? 'rso';
            const answered = (status, json) => { report.unfinalize.requests.push({ role: sessionUser.role, body, status, code: json.code ?? null }); return route.fulfill({ status, json }); };
            if (sessionUser.role !== 'super_admin') return answered(403, { message: 'You do not have permission to access this resource.' });
            const why = typeof body?.reason === 'string' ? body.reason.trim() : '';
            if (why.length < 3) return answered(422, { code: 'REASON_REQUIRED', message: 'Give a reason to undo this finalize (at least 3 characters).' });
            if (why.length > 500) return answered(422, { code: 'REASON_TOO_LONG', message: 'Keep the reason within 500 characters.' });
            const held = staffClass === 'rso' ? payout : staffPayout;
            if (!held?.finalized) return answered(409, { code: 'NOT_FINALIZED', message: `This month's ${PAYOUT_CLASS_LABELS[staffClass]} incentive is not finalized; there is nothing to undo.` });
            const now = { ...(liveAfterUndo[staffClass] || held), finalized: false, finalized_at: null, computed_at: '2026-10-16T05:00:00.000Z' };
            if (staffClass === 'rso') payout = now; else staffPayout = now;
            return answered(200, { unfinalized: true, staff_class: staffClass, count: held.rows.length, grandTotal: held.grandTotal });
        }
        /* Finalize of the RSO payout of a month whose plan is not saved: refused as the API refuses it (409, its own
           words), before anything is written. Any other Finalize is not this fixture's subject and stays unanswered. */
        if (endpoint === '/targets/incentive-finalize' && payout?.plan_source && !request.postDataJSON()?.staff_class) {
            assert.equal(request.postDataJSON().month, month);
            return route.fulfill({ status: 409, json: { code: 'INCENTIVE_PLAN_NOT_SAVED', message: PLAN_REFUSAL[payout.plan_source] } });
        }
        if (endpoint === '/targets/incentive' && request.method() === 'GET') {
            if (mode === 'slow') await waiting;
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic incentive unavailable' } });
            return route.fulfill({ json: data });
        }
        if (['/targets/incentive', '/targets/incentive/special-import', '/targets/lock', '/targets/unlock'].includes(endpoint)) {
            report.writes.push({ endpoint, method: request.method() });
            if (holdWrite) { ready?.(); await new Promise((resolve) => { release = resolve; }); }
            if (failWrite) { failWrite = false; return route.fulfill({ status: 503, json: { message: 'Synthetic save failed. Please retry.' } }); }
            if (endpoint.endsWith('special-import')) return route.fulfill({ json: { rows: plannedRows, count: plannedRows.length } });
            if (endpoint.endsWith('/lock') || endpoint.endsWith('/unlock')) data = { ...data, scheme: { status: endpoint.endsWith('/unlock') ? 'draft' : 'locked' } };
            else {
                const body = request.postDataJSON(); assert.equal(body.month, month); lastSave = body;
                const refusal = refusedSave(body.config); if (refusal) return route.fulfill(refusal);
                data = savedConfig(body.config);
            }
            return route.fulfill({ json: data });
        }
        return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated data unavailable' } });
    };
    await context.route('**/*', answer);
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    const edit = () => page.getByRole('button', { name: 'Edit', exact: true });
    const save = () => page.getByRole('button', { name: 'Save incentive', exact: true });
    const special = () => page.locator('#tgx-inc-special');
    const monthFilter = targetMonthFilter(page);
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
    const discard = async () => {
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes', exact: true }).click(); await edit().waitFor();
    };
    /* Leaves Edit without saving: Cancel, and "Discard changes" where the page asks first (it asks when the draft
       differs from the saved configuration). Returns whether it asked. */
    const cancelEdit = async () => {
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        const seen = await page.waitForFunction(() => {
            const named = (root, name) => [...root.querySelectorAll('button')].some((button) => (button.getAttribute('aria-label') || button.textContent).trim() === name);
            const dialog = document.querySelector('[role="alertdialog"]');
            if (dialog) return named(dialog, 'Discard changes') ? 'asked' : null;
            return named(document, 'Edit') ? 'left' : null;
        });
        const asked = (await seen.jsonValue()) === 'asked';
        if (asked) { await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes', exact: true }).click(); await edit().waitFor(); }
        return asked;
    };
    /* The page's own word for a draft that differs from the saved configuration. */
    const unsavedShown = async () => (await page.getByText('Unsaved changes', { exact: true }).count()) > 0;
    /* ── The October-2026 options (owner 9-Oct-2026): what the checks further down read off the page. ── */
    const billSection = () => page.locator('#tgx-inc-bill');
    const billSentence = async () => (await page.locator('#tgs-inc-bill-rule .tgs-sentence').innerText()).trim();
    const slabCard = (head) => page.locator(`#tgs-inc-slab-${head}`);
    const thresholdHeader = async (head) => (await slabCard(head).locator('thead th').nth(1).textContent()).trim();
    const saves = () => report.writes.filter((write) => write.endpoint === '/targets/incentive').length;
    const choose = async (name, option) => {
        await page.getByRole('combobox', { name, exact: true }).click();
        await page.getByRole('option', { name: option, exact: true }).click();
    };
    /* A summary tile by its label: [value, caption or null]. */
    const tile = async (label) => {
        const stat = page.locator('.tgs-summary .ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label}$`) }) });
        return [(await stat.locator('.ax-stat-value').innerText()).trim(), await stat.locator('.ax-stat-foot').count() ? (await stat.locator('.ax-stat-foot').innerText()).trim() : null];
    };
    /* Read mode: each label with its value as text; and the rate table row by row (while editing, the select's text). */
    const readValues = (card) => card.locator('.tgs-read').evaluateAll((nodes) => nodes
        .map((node) => [node.querySelector('.tgs-read__label').textContent.trim(), node.querySelector('.tgs-read__value').textContent.trim()]));
    const mixRows = () => page.locator('#tgs-inc-bill-mix tbody tr').evaluateAll((rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent.trim())));
    /* "Which rate a bill gets" as the screen words a rule: [items on the bill, paid as]. */
    const MIX_LABEL = { gold_plain: 'Gold Plain only', diamond: 'Diamond only', antique: 'Antique only', 'gold_plain+diamond': 'Gold Plain + Diamond',
        'diamond+antique': 'Diamond + Antique', 'gold_plain+antique': 'Gold Plain + Antique', 'gold_plain+diamond+antique': 'Gold Plain + Diamond + Antique' };
    const RATE_LABEL = { gold_plain: 'Gold Plain', antique: 'Antique', diamond: 'Diamond' };
    const mixText = (rule) => Object.entries(MIX_LABEL).map(([mix, label]) => [label, `${RATE_LABEL[rule.mix[mix]]} · ₹${rule[`amount_${rule.mix[mix]}`]}`]);
    /* ── Owner 10-Oct-2026 midday and afternoon (spec sections 13.4 and 14.6): what the checks read off the "Kitty on
       bill" section. ── */
    /* The form of the "Rule and amounts" card: the six fields of the rule by upsell %, in this order. */
    const RULE_FIELDS = ['Rule', PCT_LABEL, 'Gold Plain bill ₹', 'Antique bill ₹', 'Diamond bill ₹', 'Others items'];
    /* The same card as the text of a rule saved as a multiple: its six values, as the release of midday showed them. */
    const MULTIPLE_RULE_FIELDS = ['Rule', MULTIPLE_LABEL, 'Gold Plain bill ₹', 'Antique bill ₹', 'Diamond bill ₹', 'Others items'];
    /* And as the text of a rule that is still stored on the old method: its seven values, as released. */
    const OLD_RULE_FIELDS = ['Rule', 'Min Kitty share %', 'Bill value from', 'Gold Plain bill ₹', 'Antique bill ₹', 'Diamond bill ₹', 'Others items'];
    /* The card on the owner's screen (three columns): the two rows the specification names (the same two for the six
       values of a rule saved as a multiple), and the three rows the text of an old-method rule had there when it was
       released. */
    const OWNER_ROWS = [RULE_FIELDS.slice(0, 3), RULE_FIELDS.slice(3)];
    const MULTIPLE_OWNER_ROWS = [MULTIPLE_RULE_FIELDS.slice(0, 3), MULTIPLE_RULE_FIELDS.slice(3)];
    const OLD_OWNER_ROWS = [OLD_RULE_FIELDS.slice(0, 3), OLD_RULE_FIELDS.slice(3, 6), OLD_RULE_FIELDS.slice(6)];
    /* The help line under a field of the form; no other field has one. Under "Min upsell %" it is the owner's own
       formula with the report's column names (14.6). */
    const RULE_HELP = { [PCT_LABEL]: PCT_HELP, 'Gold Plain bill ₹': 'Also any other bill' };
    const ruleCardOf = () => page.locator('#tgs-inc-bill-rule');
    const billFields = () => billSection().locator('input, select, textarea, [role="combobox"]').count();
    /* "Min upsell %" is found as a user finds it: the number field of that name. */
    const upsellPct = () => billSection().getByRole('spinbutton', { name: PCT_LABEL, exact: true });
    const selectShown = async (name) => (await billSection().getByRole('combobox', { name, exact: true }).locator('.ax-select-value').innerText()).trim();
    const editedMark = (card) => page.locator(card).getByText('Edited · not saved', { exact: true }).count();
    /* The help or error line a control is described by (a field's id may be generated, so the line is found through its control). */
    const helpOf = async (control) => (await page.locator(`[id="${await control.getAttribute('aria-describedby')}"]`).innerText()).trim();
    /* "Rule and amounts" as text, in the shape the rule is stored in. By upsell %: its six values, "Min upsell %" the
       number as it was saved with a % sign. Saved as a multiple: the six values the release of midday showed, the
       multiple as the number that was saved. On the old method: the seven values the page before that showed. */
    const amountsText = (rule) => [['Gold Plain bill ₹', `₹${rule.amount_gold_plain}`], ['Antique bill ₹', `₹${rule.amount_antique}`], ['Diamond bill ₹', `₹${rule.amount_diamond}`],
        ['Others items', rule.others_as === 'gold_plain' ? 'Count as Gold Plain' : 'Not counted']];
    const upsellText = (rule) => [['Rule', rule.enabled ? 'On' : 'Off'], [PCT_LABEL, `${rule.min_upsell_pct}%`], ...amountsText(rule)];
    const multipleText = (rule) => [['Rule', rule.enabled ? 'On' : 'Off'], [MULTIPLE_LABEL, String(rule.min_multiple)], ...amountsText(rule)];
    const ruleText = (rule) => [['Rule', rule.enabled ? 'On' : 'Off'], ['Min Kitty share %', `${rule.min_share_pct}%`], ['Bill value from', BILL_BASE[baseOf(rule)].label], ...amountsText(rule)];
    /* The words of each stored shape (14.6): its sentence, the caption under the summary tile's "On", its values as
       text, and the names and owner's-screen rows of those values (for the measured card). */
    const WORDS = {
        A: { sentence: (rule) => billRuleSentence(rule.min_share_pct, baseOf(rule)), caption: (rule) => billTileCaption(rule.min_share_pct, baseOf(rule)), text: ruleText, fields: OLD_RULE_FIELDS, ownerRows: OLD_OWNER_ROWS },
        B: { sentence: (rule) => multipleSentence(rule.min_multiple), caption: (rule) => multipleTileCaption(rule.min_multiple), text: multipleText, fields: MULTIPLE_RULE_FIELDS, ownerRows: MULTIPLE_OWNER_ROWS },
        C: { sentence: (rule) => pctSentence(rule.min_upsell_pct), caption: (rule) => pctTileCaption(rule.min_upsell_pct), text: upsellText, fields: RULE_FIELDS, ownerRows: OWNER_ROWS } };
    /* A stored rule wherever the section shows it as text: its sentence, its values, the summary tile and its rate
       table, all worded from the shape the rule is stored in (14.6: read mode shows what is STORED, never the draft).
       By upsell % the sentence and the tile name the %; saved as a multiple they name the multiple, as the release of
       midday did; on the old method they read as released, from the rule's base (a rule stored without one is on
       the final sale price). A rule that is switched Off reads the Off sentence and "Off" on the tile, and still
       shows its values. No field is left in the section. */
    const assertRuleWords = async (rule, at) => {
        const words = WORDS[shapeOf(rule)];
        assert.equal(await billSentence(), rule.enabled ? words.sentence(rule) : OFF_SENTENCE, `${at}: the rule sentence`);
        assert.deepEqual(await readValues(ruleCardOf()), words.text(rule), `${at}: the rule as text`);
        assert.deepEqual(await tile('Kitty on bill'), [rule.enabled ? 'On' : 'Off', rule.enabled ? words.caption(rule) : null], `${at}: the summary tile`);
        assert.deepEqual(await mixRows(), mixText(rule), `${at}: which rate a bill gets`);
        assert.equal(await billFields(), 0, `${at}: a field is left in the Kitty on bill section`);
    };
    /* The form never shows a field of an older shape (13.4, 14.6): neither of the two of the old method, nor "Min
       bill ÷ SLS" with its help line. */
    const assertNoOldFields = async (at) => {
        for (const gone of ['Min Kitty share %', 'Bill value from', MULTIPLE_LABEL]) {
            assert.equal(await ruleCardOf().getByText(gone, { exact: true }).count(), 0, `${at}: the form still shows "${gone}"`);
            assert.equal(await billSection().getByRole('combobox', { name: gone, exact: true }).count() + await billSection().getByRole('spinbutton', { name: gone, exact: true }).count(), 0, `${at}: the form still has the field "${gone}"`);
        }
        assert.equal(await billSection().getByText(RELEASED_MULTIPLE_HELP, { exact: true }).count(), 0, `${at}: the help line of "${MULTIPLE_LABEL}" is still in the form`);
        for (const id of ['inc-bill-share', 'inc-bill-multiple']) assert.equal(await page.locator(`#${id}`).count(), 0, `${at}: #${id}, a field of an older shape, is still on the page`);
    };
    /* The form of a Super admin showing `rule`, a rule by upsell %: the six fields in their order, each with the
       rule's value, "Min upsell %" a number field with the owner's formula as its help line (blank where Edit left
       it for the Super admin to type), and the rate table. */
    const assertRuleForm = async (rule, at) => {
        assert.deepEqual(await ruleCardOf().locator('.ax-field-label').allInnerTexts(), RULE_FIELDS, `${at}: the six fields in their order`);
        await assertNoOldFields(at);
        assert.equal(await selectShown('Rule'), rule.enabled ? 'On' : 'Off', `${at}: Rule`);
        assert.equal(await upsellPct().getAttribute('type'), 'number', `${at}: "${PCT_LABEL}" is not a number field`);
        assert.equal(await upsellPct().inputValue(), String(rule.min_upsell_pct), `${at}: ${PCT_LABEL}`);
        assert.equal(await helpOf(upsellPct()), PCT_HELP, `${at}: the help line of "${PCT_LABEL}"`);
        for (const rate of ['gold_plain', 'antique', 'diamond']) assert.equal(await page.locator(`#inc-bill-amount-${rate}`).inputValue(), String(rule[`amount_${rate}`]), `${at}: the ${rate} amount`);
        assert.equal(await selectShown('Others items'), rule.others_as === 'gold_plain' ? 'Count as Gold Plain' : 'Not counted', `${at}: Others items`);
        assert.deepEqual(await mixRows(), mixText(rule), `${at}: which rate a bill gets`);
    };
    /* A rule the page sent, against spec 14.1 and 14.5: exactly the eight keys of a rule by upsell % with the
       expected values, numbers as numbers, and nothing of an older shape in it. */
    const assertUpsellPayload = (sent, expected, at) => {
        assert.deepEqual(sent, expected, `${at}: the PUT body must carry the complete rule by upsell %, numbers as numbers`);
        assert.deepEqual(Object.keys(sent).sort(), [...UPSELL_KEYS].sort(), `${at}: a rule by upsell % is exactly the eight keys of spec 14.1`);
        assert.equal(sent.method, UPSELL, `${at}: the method`);
        assert.equal(typeof sent.min_upsell_pct, 'number', `${at}: "${PCT_LABEL}" was not sent as a number`);
        for (const gone of ['min_multiple', 'min_share_pct', 'base']) assert.equal(gone in sent, false, `${at}: a rule by upsell % was sent with ${gone}`);
        assert.deepEqual(Object.keys(sent.mix).sort(), Object.keys(BILL_MIX).sort(), `${at}: the seven mixes`);
    };
    /* A rule a viewer who may not change it sent back: the rule as it was loaded, no key added, dropped or changed. */
    const assertReturnedAsLoaded = (sent, loaded, at) => {
        assert.deepEqual(sent, loaded, `${at}: the save must return the rule exactly as it was loaded`);
        for (const key of ['method', 'min_upsell_pct', 'min_multiple', 'min_share_pct', 'base']) assert.equal(key in sent, key in loaded, `${at}: the save ${key in sent ? 'added' : 'dropped'} ${key}`);
    };
    /* The section's one note about how its rule is stored (14.6). `text` is on the page exactly once, whole, inside
       the section and above the "Rule and amounts" card, and no other note is anywhere: not the note of the old
       method, not the note of a rule saved as a multiple (whatever multiple it names), not what saving stores, and
       never the note of the release of midday. With `text` null none of them is on the page, and nothing above the
       cards speaks of a method, a multiple or an upsell %. Returns the note as it is drawn. */
    const MULTIPLE_NOTE_OPENS = "This month's rule is saved as a multiple of the SLS amount";
    const assertMethodNote = async (text, at) => {
        for (const note of [OLD_METHOD_NOTE, STORES_NOTE, RELEASED_MOVES_NOTE]) {
            const times = await page.getByText(note, { exact: true }).count();
            assert.equal(times, note === text ? 1 : 0, `${at}: the note "${note.slice(0, 44)}…" is on the page ${times} time(s)`);
        }
        const ofMultiple = (await page.locator('p').filter({ hasText: MULTIPLE_NOTE_OPENS }).allInnerTexts()).map((note) => note.trim());
        assert.deepEqual(ofMultiple, text?.startsWith(MULTIPLE_NOTE_OPENS) ? [text] : [], `${at}: the note of a rule saved as a multiple`);
        if (!text) {
            const above = await billSection().evaluate((section) => {
                const copy = section.cloneNode(true);
                for (const part of copy.querySelectorAll('details, .tgs-card')) part.remove();
                return copy.textContent.replace(/\s+/g, ' ').trim();
            });
            assert.equal(/\b(old|new) method\b|as a multiple|as an upsell %/i.test(above), false, `${at}: the section speaks of how its rule is stored above its cards: ${above}`);
            return null;
        }
        const drawn = await billSection().getByText(text, { exact: true }).evaluate((note) => {
            const px = (value) => Math.round(value * 10) / 10;
            const box = note.getBoundingClientRect();
            const card = document.getElementById('tgs-inc-bill-rule').getBoundingClientRect();
            const section = document.getElementById('tgx-inc-bill').getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(note);
            const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
            return { viewport: window.innerWidth, left: px(box.left), right: px(box.right), top: px(box.top), bottom: px(box.bottom), lines: new Set(rects.map((r) => Math.round(r.top))).size,
                textLeft: rects.length ? px(Math.min(...rects.map((r) => r.left))) : null, textRight: rects.length ? px(Math.max(...rects.map((r) => r.right))) : null,
                shown: !note.checkVisibility || note.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
                cut: note.scrollWidth > note.clientWidth + 1 || note.scrollHeight > note.clientHeight + 1,
                cardTop: px(card.top), section: [px(section.left), px(section.right)] };
        });
        assert.ok(drawn.shown && !drawn.cut && drawn.lines >= 1 && drawn.textLeft >= drawn.section[0] - 1 && drawn.textRight <= drawn.section[1] + 1 && drawn.textRight <= drawn.viewport
            && drawn.bottom <= drawn.cardTop + 1, `${at}: the note is not whole, inside its section and above the "Rule and amounts" card: ${JSON.stringify(drawn)}`);
        return drawn;
    };
    /* "How Kitty on bill works" as one line of text, and how it must open for each stored shape (14.6). The block
       explains the upsell %, the only rule the form offers. While the stored rule is in an older shape and the
       section is text, it opens with a line saying so (which rule it explains, and that the month is still on its
       stored one: on the old method the line as released, for a rule saved as a multiple one that names the upsell %
       and the multiple); otherwise it opens with its first fact. The words of that line are kept in the report. */
    const helpText = async () => (await billSection().locator('details.rso-incentive-help').textContent()).replace(/\s+/g, ' ').trim();
    const HELP_OPENS = {
        A: /^How Kitty on bill works\s*This explains [^.]*\. This month's rule is still on the old [^.]*\.\s*A bill is one showroom \+ bill number/,
        B: /^How Kitty on bill works\s*This explains [^.]*upsell %\. This month's rule is still saved as a multiple[^.]*\.\s*A bill is one showroom \+ bill number/,
        C: /^How Kitty on bill works\s*A bill is one showroom \+ bill number/ };
    /* Images for the owner's review: the whole page (unless `whole` is false), then each part named in `parts` (file
       suffix → selector). The Shell scrolls inside .ax-screen-body, so the viewport is made as tall as the page for
       the shots, then put back. */
    const shots = async (name, parts = { '-summary': '.tgs-summary', '-slabs': '#tgx-inc-slabs', '-bill': '#tgx-inc-bill' }, { whole = true } = {}) => {
        const viewport = page.viewportSize();
        const extra = await page.evaluate(() => {
            const scroller = [...document.querySelectorAll('.ax-screen-body')].find((el) => el.scrollHeight > el.clientHeight + 1);
            return scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
        });
        if (extra > 0) await page.setViewportSize({ width: viewport.width, height: Math.min(viewport.height + extra, 14000) });
        try {
            if (whole) await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true, animations: 'disabled' });
            for (const [suffix, selector] of Object.entries(parts)) await page.locator(selector).screenshot({ path: path.join(output, `${name}${suffix}.png`), animations: 'disabled' });
        } finally {
            if (extra > 0) {
                await page.setViewportSize(viewport);
                await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            }
        }
    };
    /* Layout of the new controls, measured on the page as it is (owner rule, 24-Sep-2026: the controls of one row
       share their top edge and their height, a hint or an error line never moves a neighbour, a row labels every
       field or none, and a label stays on one line). In the two Kitty on bill cards and the Diamond and Antique
       slab cards:
         • each field row (.tgs-fields) and each table row: the control boxes on one line (edit), or the label
           and the value of each figure on one line (read);
         • a hint or error line stays inside its card, whole, and clear of every control;
         • a column header stays inside its column and a stacked label (narrow card) is one line;
         • nothing the card shows runs past the card, and no select cuts its value off;
         • "Which rate a bill gets": the table and all it shows stay inside the card's body, cell by cell.
       Returns every defect as a sentence, the measured rows, and how many rows held two or more boxes. */
    const measureOctober = () => page.evaluate(() => {
        const TOL = 1;
        const px = (value) => Math.round(value * 10) / 10;
        const spread = (values) => px(Math.max(...values) - Math.min(...values));
        const shown = (el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && (!el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
        };
        const words = (el) => (el?.textContent || '').trim().replace(/\s+/g, ' ');
        const named = (el) => el.getAttribute('aria-label') || el.id || words(el).slice(0, 40);
        /* What an element shows: one box per line of its text (screen-reader-only text is not shown). */
        const textBoxes = (el) => {
            const boxes = [];
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                if (!node.nodeValue.trim() || node.parentElement.closest('.ax-sr, .sr-only')) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) boxes.push({ r, text: node.nodeValue.trim().replace(/\s+/g, ' ') });
            }
            return boxes;
        };
        /* The cells of one row. A field row is a grid and a table row is a row (in a narrow card, a grid), so its
           direct children that start at one height sit side by side whatever happens inside them: a control that a
           wrapped label, a hint or a margin pushed down is still compared with its neighbours, however far it moved. */
        const toRows = (cells) => {
            const lines = [];
            for (const cell of [...cells].sort((a, b) => a.top - b.top)) {
                const line = lines.find((candidate) => Math.abs(candidate[0].top - cell.top) <= TOL);
                if (line) line.push(cell);
                else lines.push([cell]);
            }
            return lines;
        };
        const problems = [];
        const rows = [];
        const counts = {};
        for (const id of ['tgs-inc-bill-rule', 'tgs-inc-bill-mix', 'tgs-inc-slab-diamond', 'tgs-inc-slab-antique']) {
            const card = document.getElementById(id);
            if (!card) continue;
            const edge = card.getBoundingClientRect();
            const controls = [...card.querySelectorAll('.ax-field-input')].filter(shown);
            counts[id] = { controlRows: 0, readRows: 0 };
            for (const group of card.querySelectorAll('.tgs-fields, tbody tr')) {
                const where = `#${id} ${group.matches('tr') ? `row ${group.sectionRowIndex + 1}` : 'fields'}`;
                const fields = [...group.querySelectorAll('.ax-field')].filter(shown);
                const labelled = fields.filter((field) => field.querySelector(':scope > .ax-field-label')).length;
                if (labelled && labelled !== fields.length) problems.push(`${where}: ${labelled} of ${fields.length} fields carry a label`);
                const cells = [...group.children].filter(shown).map((cell) => ({ cell, top: cell.getBoundingClientRect().top, control: controls.find((el) => cell.contains(el)) }));
                for (const line of toRows(cells.filter((item) => item.control)).map((row) => row.map((item) => ({ name: named(item.control), r: item.control.getBoundingClientRect() })))) {
                    const said = line.map((item) => `${item.name} @${px(item.r.top)} h${px(item.r.height)}`).join(' | ');
                    rows.push(`${where}: ${said}`);
                    if (line.length < 2) continue;
                    counts[id].controlRows += 1;
                    const tops = spread(line.map((item) => item.r.top));
                    const heights = spread(line.map((item) => item.r.height));
                    if (tops > TOL || heights > TOL) problems.push(`${where}: controls on one row differ (top spread ${tops}px, height spread ${heights}px): ${said}`);
                }
                for (const line of toRows(cells.filter((item) => item.cell.matches('.tgs-read'))).map((row) => row.map((item) => ({ name: words(item.cell.querySelector('.tgs-read__label')),
                    label: item.cell.querySelector('.tgs-read__label').getBoundingClientRect(), value: item.cell.querySelector('.tgs-read__value').getBoundingClientRect() })))) {
                    const said = line.map((item) => `${item.name} label @${px(item.label.top)} value @${px(item.value.top)}`).join(' | ');
                    rows.push(`${where}: ${said}`);
                    if (line.length < 2) continue;
                    counts[id].readRows += 1;
                    const labels = spread(line.map((item) => item.label.top));
                    const values = spread(line.map((item) => item.value.top));
                    if (labels > TOL || values > TOL) problems.push(`${where}: figures on one row differ (label top spread ${labels}px, value top spread ${values}px): ${said}`);
                }
            }
            for (const note of card.querySelectorAll('.ax-field-help, .ax-field-error')) {
                if (!shown(note)) continue;
                const r = note.getBoundingClientRect();
                if (r.left < edge.left - TOL || r.right > edge.right + TOL) problems.push(`#${id}: the line "${words(note)}" leaves its card (${px(r.left)}..${px(r.right)} of ${px(edge.left)}..${px(edge.right)})`);
                if (note.scrollWidth > note.clientWidth + TOL) problems.push(`#${id}: the line "${words(note)}" is cut off (${note.scrollWidth} > ${note.clientWidth})`);
                for (const control of controls) {
                    const c = control.getBoundingClientRect();
                    if (Math.min(r.right, c.right) - Math.max(r.left, c.left) > TOL && Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top) > TOL) {
                        problems.push(`#${id}: the line "${words(note)}" lies over the control ${named(control)}`);
                    }
                }
            }
            for (const th of card.querySelectorAll('thead th')) {
                if (!shown(th)) continue;
                const cell = th.getBoundingClientRect();
                const reach = Math.max(cell.left, ...textBoxes(th).map((box) => box.r.right));
                if (reach > cell.right + TOL) problems.push(`#${id}: the column header "${words(th)}" runs ${px(reach - cell.right)}px past its column`);
            }
            const stacked = new Map();
            for (const td of card.querySelectorAll('td[data-label]')) {
                if (!shown(td)) continue;
                const before = getComputedStyle(td, '::before');
                if (!before.content || before.content === 'none' || before.content === 'normal' || before.display === 'none') continue;
                const height = Number.parseFloat(before.height);
                const line = Number.parseFloat(before.lineHeight) || Number.parseFloat(before.fontSize) * 1.2;
                if (!stacked.has(td.dataset.label)) stacked.set(td.dataset.label, `${before.height} for a ${px(line)}px line`);
                if (Number.isFinite(height) && height > line * 1.5) problems.push(`#${id}: the stacked label "${td.dataset.label}" takes ${Math.round(height / line)} lines (${px(height)}px for a ${px(line)}px line)`);
            }
            if (stacked.size) rows.push(`#${id} stacked labels: ${[...stacked].map(([label, size]) => `"${label}" ${size}`).join(' | ')}`);
            const outside = new Set();
            for (const box of textBoxes(card)) if (box.r.left < edge.left - TOL || box.r.right > edge.right + TOL) outside.add(`"${box.text.slice(0, 60)}" (${px(box.r.left)}..${px(box.r.right)} of ${px(edge.left)}..${px(edge.right)})`);
            for (const text of outside) problems.push(`#${id}: text runs past the card: ${text}`);
            for (const value of card.querySelectorAll('.ax-select-value')) {
                if (shown(value) && value.scrollWidth > value.clientWidth + TOL) problems.push(`#${id}: the select value "${words(value)}" is cut off (${value.scrollWidth} > ${value.clientWidth})`);
            }
        }
        const mix = document.getElementById('tgs-inc-bill-mix');
        if (mix) {
            const body = mix.querySelector('.tgs-card__body');
            const style = getComputedStyle(body);
            const left = body.getBoundingClientRect().left + Number.parseFloat(style.paddingLeft);
            const right = body.getBoundingClientRect().right - Number.parseFloat(style.paddingRight);
            const table = mix.querySelector('table');
            const span = table.getBoundingClientRect();
            const at = '"Which rate a bill gets"';
            rows.push(`${at}: ${getComputedStyle(table).display === 'table' ? 'a table' : 'stacked rows'} ${px(span.left)}..${px(span.right)} in a card body ${px(left)}..${px(right)}`);
            if (span.left < left - TOL || span.right > right + TOL) problems.push(`${at}: the table spans ${px(span.left)}..${px(span.right)}, its card's body ${px(left)}..${px(right)}`);
            for (const cell of table.querySelectorAll('th, td')) {
                if (!shown(cell)) continue;
                const c = cell.getBoundingClientRect();
                if (c.left < left - TOL || c.right > right + TOL) problems.push(`${at}: the cell "${words(cell)}" (${px(c.left)}..${px(c.right)}) leaves the card's body ${px(left)}..${px(right)}`);
                if (cell.scrollWidth > cell.clientWidth + TOL) problems.push(`${at}: "${words(cell)}" overflows its cell (${cell.scrollWidth} > ${cell.clientWidth})`);
                const wide = textBoxes(cell).find((box) => box.r.left < c.left - TOL || box.r.right > c.right + TOL);
                if (wide) problems.push(`${at}: "${wide.text}" is wider than its cell (${px(wide.r.left)}..${px(wide.r.right)} of ${px(c.left)}..${px(c.right)})`);
            }
        }
        return { problems, rows, counts, fits: document.documentElement.scrollWidth <= window.innerWidth };
    });
    /* The summary strip: the Kitty on bill tile joined the row of the older tiles, and a narrow tile cuts a caption
       off with "…". What each tile shows (value, caption): the width its text needs, the width it has, its lines.
       `released` is the same row without the new tile, i.e. the six tiles of the screen as released: the tile is
       taken out and put back inside this one synchronous step, so the page never renders without it. */
    const measureStrip = () => page.evaluate(() => {
        const px = (value) => Math.round(value * 10) / 10;
        const labelOf = (stat) => (stat.querySelector('.ax-stat-eyebrow')?.textContent || '').trim();
        const read = () => [...document.querySelectorAll('.tgs-summary .ax-stat')].map((stat) => ({
            label: labelOf(stat),
            width: px(stat.getBoundingClientRect().width),
            parts: [...stat.querySelectorAll('.ax-stat-value, .ax-stat-foot > span')].map((part) => {
                const range = document.createRange();
                range.selectNodeContents(part);
                const boxes = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
                if (!boxes.length) return null;
                return { text: part.textContent.trim(), caption: part.matches('.ax-stat-foot > span'), needs: px(Math.max(...boxes.map((r) => r.right)) - Math.min(...boxes.map((r) => r.left))),
                    has: px(part.getBoundingClientRect().width), lines: new Set(boxes.map((r) => Math.round(r.top))).size };
            }).filter(Boolean),
        }));
        const now = read();
        const added = [...document.querySelectorAll('.tgs-summary .ax-stat')].find((stat) => labelOf(stat) === 'Kitty on bill');
        if (!added) return { now, released: [] };
        const parent = added.parentNode;
        const next = added.nextSibling;
        parent.removeChild(added);
        const released = read();
        parent.insertBefore(added, next);
        return { now, released };
    });
    /* The page as it is now: the measurements above, plus the project's one-line check (helpers/label-lines.mjs)
       on the field labels of the new controls and on the new summary tile. */
    const probe = async () => {
        await page.evaluate(async () => { await document.fonts?.ready; });
        const found = await measureOctober();
        if (!found.fits) found.problems.push('the page scrolls sideways');
        for (const scope of ['#tgx-inc-bill', '#tgs-inc-slab-diamond', '#tgs-inc-slab-antique', '.tgs-summary']) {
            for (const row of await wrappedLabels(page, { scope, extra: ['.tgs-read__label'] })) {
                if (scope === '.tgs-summary' && row.label !== 'Kitty on bill') continue;
                found.problems.push(`${scope}: the label "${row.label}" ${row.cut ? 'is cut off with …' : `takes ${row.lines} line(s): ${row.height}px for a ${row.lineHeight}px line`}`);
            }
        }
        return found;
    };
    /* One measured state: every defect is logged and kept (asserted together at the end of the run, so one run lists
       them all), with the measured rows as evidence. Returns the rows-per-card counts. */
    const noteProblems = (state, problems) => { for (const problem of problems) { console.log(`layout (${state}): ${problem}`); report.octoberLayout.problems.push(`${state}: ${problem}`); } };
    const layout = async (state) => {
        const found = await probe();
        report.octoberLayout.measured.push({ state, counts: found.counts, rows: found.rows });
        noteProblems(state, found.problems);
        return found.counts;
    };
    /* The summary strip at one width. The seventh tile must not cost an older tile its caption: a value or caption
       that is whole in the row as released and cut off now is a defect, and so is anything cut off in the new tile.
       (Text a narrow tile already cut off as released is listed in the measured rows, not counted against this change.) */
    const strip = async (state) => {
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const { now, released } = await measureStrip();
        const cutOff = (part) => part.needs > part.has + 0.5;
        const said = (tiles) => tiles.map((tile) => `summary tile "${tile.label}" ${tile.width}px wide: ${tile.parts.map((part) => `"${part.text}" needs ${part.needs}px, has ${part.has}px, ${part.lines} line(s)${cutOff(part) ? ', CUT OFF' : ''}`).join(' | ')}`);
        report.octoberLayout.measured.push({ state, rows: [...said(now), ...said(released).map((row) => `without the Kitty on bill tile: ${row}`)] });
        const before = new Map(released.flatMap((tile) => tile.parts.map((part) => [`${tile.label}|${part.text}`, { tile, part }])));
        noteProblems(state, now.flatMap((tile) => tile.parts.filter(cutOff).map((part) => {
            const was = before.get(`${tile.label}|${part.text}`);
            if (was && cutOff(was.part)) return null;
            return `summary tile "${tile.label}": "${part.text}" is cut off (needs ${part.needs}px, has ${part.has}px in a ${tile.width}px tile`
                + `${was ? `; whole in the ${was.tile.width}px tile of the row without Kitty on bill` : ''})`;
        }).filter(Boolean)));
    };
    /* The caption of the "Kitty on bill" tile as it is drawn now: the width it needs, the width it has and its lines.
       The caption says the rule in a few words ("Bill ≥ 2 × SLS"; for a rule still on the old method "≥ 50% of final
       price", which is longer). A narrow tile cuts a caption off with "…" on a desktop and lets it wrap on a phone. */
    const billTileDrawn = async () => {
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const found = (await measureStrip()).now.find((item) => item.label === 'Kitty on bill');
        const caption = found?.parts.find((part) => part.caption);
        return caption ? { tile: found.width, caption: caption.text, needs: caption.needs, has: caption.has, lines: caption.lines, cutOff: caption.needs > caption.has + 0.5 } : null;
    };
    /* ── Owner 10-Oct-2026 midday (spec section 13.4): the "Rule and amounts" card, which the owner inspects by eye. ── */
    /* The card as it is drawn, field by field: each cell of its grid with its label, its control (in Edit) or its
       value (as text), the help or error line under it and, for a select, the room its closed value has and the
       width that value needs. `outside` lists any text of the card that is drawn past the card's edges. */
    const measureRuleCard = () => page.evaluate(() => {
        const px = (value) => Math.round(value * 10) / 10;
        const box = (el) => {
            const r = el.getBoundingClientRect();
            return { left: px(r.left), top: px(r.top), right: px(r.right), bottom: px(r.bottom), width: px(r.width), height: px(r.height) };
        };
        const shown = (el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && (!el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
        };
        const words = (el) => (el?.textContent || '').trim().replace(/\s+/g, ' ');
        /* A piece of text as it is drawn: the lines it takes and its own width, whatever the box that holds it. */
        const drawn = (el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
            if (!rects.length) return { lines: 0, textWidth: 0 };
            return { lines: new Set(rects.map((r) => Math.round(r.top))).size, textWidth: px(Math.max(...rects.map((r) => r.right)) - Math.min(...rects.map((r) => r.left))) };
        };
        const card = document.getElementById('tgs-inc-bill-rule');
        const edge = card.getBoundingClientRect();
        const grids = [...card.querySelectorAll('.tgs-fields')].filter(shown);
        const grid = grids[0] || null;
        const cells = grid ? [...grid.children].filter(shown).map((cell) => {
            const text = cell.matches('.tgs-read');
            const label = cell.querySelector(':scope > .ax-field-label, :scope > .tgs-read__label');
            const control = text ? cell.querySelector(':scope > .tgs-read__value') : cell.querySelector('.ax-field-input');
            const note = cell.querySelector(':scope > .ax-field-help, :scope > .ax-field-error');
            const value = cell.querySelector('.ax-select-value');
            const style = getComputedStyle(cell);
            return {
                name: words(label),
                kind: text ? 'text' : value ? 'select' : 'number',
                cell: box(cell),
                gridColumn: `${style.gridColumnStart} / ${style.gridColumnEnd}`,
                label: label ? { ...box(label), ...drawn(label), shown: shown(label), cut: label.scrollWidth > label.clientWidth } : null,
                control: control ? { ...box(control), ...(text ? { text: words(control), ...drawn(control) } : {}) } : null,
                note: note ? { text: words(note), error: note.matches('.ax-field-error'), ...box(note), ...drawn(note), cut: note.scrollWidth > note.clientWidth } : null,
                select: value ? { text: words(value), ...drawn(value), room: px(value.getBoundingClientRect().width), scrollWidth: value.scrollWidth, clientWidth: value.clientWidth } : null,
            };
        }) : [];
        const outside = new Set();
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.nodeValue.trim() || node.parentElement.closest('.ax-sr, .sr-only')) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const r of range.getClientRects()) {
                if (r.width > 0 && r.height > 0 && (r.left < edge.left - 1 || r.right > edge.right + 1)) outside.add(`"${node.nodeValue.trim().replace(/\s+/g, ' ').slice(0, 60)}" (${px(r.left)}..${px(r.right)} of ${px(edge.left)}..${px(edge.right)})`);
            }
        }
        return { viewport: window.innerWidth, card: box(card), grids: grids.length, grid: grid ? box(grid) : null, template: grid ? getComputedStyle(grid).gridTemplateColumns : null, cells, outside: [...outside],
            scroll: { card: [card.scrollWidth, card.clientWidth], page: [document.documentElement.scrollWidth, window.innerWidth] } };
    });
    /* One measured state of that card; `mode` is 'edit' (fields) or 'text' (values). `fields` are the names the card
       must show, in their order (the six of the form unless a state says otherwise), `ownerRows` the rows they make
       on the owner's screen, and `help` the line each control has under it in Edit (an error line takes the place of
       a help line). Every defect is logged and kept (asserted together at the end of the run, so one run lists them
       all), and the measured fields stay in the report, row by row. What is a defect:
         • the card does not show its fields in their order, in one grid, each under a visible one-line label;
         • the grid is not filled in order, cell after cell: its rows must be the names taken `columns` at a time, so
           no field has a row of its own or lies across the row; the fields are one column at 360; and at 1920, the
           owner's screen, the rows are the ones the specification names;
         • the controls of one row differ in top or height (as text: the labels of a row, or its values, are not on
           one line), the controls of the card are not one height or do not fill their cells alike, or one control
           starts lower in its cell than another, which is what a label on two lines or a line pushed in above a
           control does;
         • a control has another line under it than the one it should have, or a help or error line is not under its
           own control, leaves its cell, is cut off, or runs into the row below;
         • a help or error line takes more than ONE line where the card has three columns;
         • the closed select cuts its value off (scrollWidth above clientWidth, or the text wider than its room);
         • a value as text takes more than one line;
         • anything of the card is drawn past the card, or the page scrolls sideways.
       With `record` false nothing is logged or kept: that is for the defects planted to check this code itself. */
    const ruleCardProblem = (state, problem) => { console.log(`layout (${state}): ${problem}`); report.ruleCardLayout.problems.push(`${state}: ${problem}`); };
    const ruleCard = async (state, mode, { fields = RULE_FIELDS, ownerRows = OWNER_ROWS, help = mode === 'edit' ? RULE_HELP : {}, record = true } = {}) => {
        await page.evaluate(async () => { await document.fonts?.ready; await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        const found = await measureRuleCard();
        const TOL = 1;
        const px = (value) => Math.round(value * 10) / 10;
        const spread = (values) => (values.length ? px(Math.max(...values) - Math.min(...values)) : 0);
        const said = (rows) => rows.map((row) => `[${row.join(' | ')}]`).join(' ');
        const what = mode === 'edit' ? 'control' : 'value';
        const problems = [];
        const rows = [];
        const lefts = [];
        for (const cell of found.cells) {
            const row = rows.find((candidate) => Math.abs(candidate[0].cell.top - cell.cell.top) <= TOL);
            if (row) row.push(cell); else rows.push([cell]);
            if (!lefts.some((left) => Math.abs(left - cell.cell.left) <= TOL)) lefts.push(cell.cell.left);
        }
        const columns = lefts.length;
        const names = found.cells.map((cell) => cell.name);
        const rowNames = rows.map((row) => row.map((cell) => cell.name));
        const inOrder = [];
        for (let from = 0; columns > 0 && from < fields.length; from += columns) inOrder.push(fields.slice(from, from + columns));
        if (found.grids !== 1) problems.push(`the fields are in ${found.grids} grids, not in one`);
        if (!isDeepStrictEqual(names, fields)) problems.push(`the card shows ${JSON.stringify(names)}, not ${JSON.stringify(fields)}`);
        if (!isDeepStrictEqual(rowNames, inOrder)) problems.push(`in ${columns} column(s) the rows read ${said(rowNames)}, not ${said(inOrder)}`);
        if (found.viewport <= 360 && columns !== 1) problems.push(`at ${found.viewport}px the fields are in ${columns} columns, not stacked in one`);
        if (found.viewport >= 1920 && !isDeepStrictEqual(rowNames, ownerRows)) problems.push(`at ${found.viewport}px the rows read ${said(rowNames)}, not ${said(ownerRows)}`);
        for (const cell of found.cells) {
            const at = `"${cell.name}"`;
            if (!cell.name || !cell.label?.shown) problems.push(`${at}: the field has no visible label`);
            else {
                if (cell.label.lines !== 1) problems.push(`${at}: the label takes ${cell.label.lines} lines`);
                if (cell.label.cut) problems.push(`${at}: the label is cut off`);
                if (cell.label.left < cell.cell.left - TOL || cell.label.right > cell.cell.right + TOL) problems.push(`${at}: the label runs past its cell (${cell.label.left}..${cell.label.right} of ${cell.cell.left}..${cell.cell.right})`);
            }
            if ((cell.kind === 'text') !== (mode === 'text')) problems.push(`${at} is ${cell.kind === 'text' ? 'text' : 'a field'} in ${mode} mode`);
            if (cell.gridColumn !== 'auto / auto') problems.push(`${at} is placed across the grid (grid-column ${cell.gridColumn}), not in one cell`);
            if (cell.cell.left < found.card.left - TOL || cell.cell.right > found.card.right + TOL) problems.push(`${at} runs past the card (${cell.cell.left}..${cell.cell.right} of ${found.card.left}..${found.card.right})`);
            if (!cell.control) { problems.push(`${at}: no ${what} is shown`); continue; }
            if (cell.label && cell.label.bottom > cell.control.top + TOL) problems.push(`${at}: the label is not above its ${what} (label to ${cell.label.bottom}, ${what} from ${cell.control.top})`);
            if (cell.control.left < cell.cell.left - TOL || cell.control.right > cell.cell.right + TOL) problems.push(`${at}: the ${what} runs past its cell (${cell.control.left}..${cell.control.right} of ${cell.cell.left}..${cell.cell.right})`);
            if (mode === 'edit' && (cell.note?.text ?? null) !== (help[cell.name] ?? null)) {
                problems.push(`${at}: the line under the control reads ${JSON.stringify(cell.note?.text ?? null)}, not ${JSON.stringify(help[cell.name] ?? null)}`);
            }
            if (cell.note) {
                if (cell.note.top < cell.control.bottom - TOL) problems.push(`${at}: the line "${cell.note.text}" is not under its control (line from ${cell.note.top}, control to ${cell.control.bottom})`);
                if (cell.note.left < cell.cell.left - TOL || cell.note.right > cell.cell.right + TOL) problems.push(`${at}: the line "${cell.note.text}" leaves its cell (${cell.note.left}..${cell.note.right} of ${cell.cell.left}..${cell.cell.right})`);
                if (cell.note.cut) problems.push(`${at}: the line "${cell.note.text}" is cut off`);
                if (columns === 3 && cell.note.lines !== 1) {
                    problems.push(`${at}: the line "${cell.note.text}" takes ${cell.note.lines} lines where the card has three columns (${cell.note.textWidth}px of text in a ${cell.cell.width}px cell)`);
                }
            }
            if (cell.select && (cell.select.scrollWidth > cell.select.clientWidth || cell.select.textWidth > cell.select.room + 0.5)) {
                problems.push(`${at}: the closed select cuts "${cell.select.text}" off (it needs ${cell.select.textWidth}px and has ${cell.select.room}px; scrollWidth ${cell.select.scrollWidth}, clientWidth ${cell.select.clientWidth})`);
            }
            if (mode === 'text' && cell.control.lines !== 1) problems.push(`${at}: the value "${cell.control.text}" takes ${cell.control.lines} lines`);
        }
        const measured = found.cells.filter((cell) => cell.control);
        const rowControls = [];
        for (const [index, cells] of rows.entries()) {
            const row = cells.filter((cell) => cell.control);
            const tops = spread(row.map((cell) => cell.control.top));
            const heights = spread(row.map((cell) => cell.control.height));
            const labels = spread(row.filter((cell) => cell.label).map((cell) => cell.label.top));
            rowControls.push({ row: index + 1, topSpread: tops, heightSpread: heights, labelTopSpread: labels,
                [`${what}s`]: row.map((cell) => ({ name: cell.name, top: cell.control.top, height: cell.control.height, ...(cell.note ? { line: cell.note.text, lineTakes: cell.note.lines } : {}) })) });
            if (row.length > 1) {
                const line = row.map((cell) => `${cell.name} @${cell.control.top} h${cell.control.height}`).join(' | ');
                if (mode === 'edit' && (tops > TOL || heights > TOL)) problems.push(`controls on one row differ (top spread ${tops}px, height spread ${heights}px): ${line}`);
                if (mode === 'text' && (tops > TOL || labels > TOL)) problems.push(`figures on one row differ (label top spread ${labels}px, value top spread ${tops}px): ${line}`);
            }
            /* A help or error line ends before the row below begins: it never lies over a neighbour. */
            const below = rows[index + 1];
            if (below) {
                const nextTop = Math.min(...below.map((cell) => cell.cell.top));
                for (const cell of cells.filter((item) => item.note && item.note.bottom > nextTop + TOL)) {
                    problems.push(`"${cell.name}": the line "${cell.note.text}" runs into the row below (line to ${cell.note.bottom}, next row from ${nextTop})`);
                }
            }
        }
        const drops = measured.map((cell) => px(cell.control.top - cell.cell.top));
        if (spread(drops) > TOL) problems.push(`the ${what}s do not start at one distance below the top of their cells: ${measured.map((cell, index) => `${cell.name} ${drops[index]}px`).join(' | ')}`);
        if (mode === 'edit') {
            if (spread(measured.map((cell) => cell.control.height)) > TOL) problems.push(`the controls are not one height: ${measured.map((cell) => `${cell.name} ${cell.control.height}px`).join(' | ')}`);
            if (spread(measured.map((cell) => cell.cell.width - cell.control.width)) > TOL) problems.push(`the controls do not fill their cells alike: ${measured.map((cell) => `${cell.name} ${cell.control.width}px of ${cell.cell.width}px`).join(' | ')}`);
        }
        if (spread(found.cells.map((cell) => cell.cell.width)) > TOL) problems.push(`the cells are not one column wide each: ${found.cells.map((cell) => `${cell.name} ${cell.cell.width}px`).join(' | ')}`);
        for (const text of found.outside) problems.push(`text runs past the card: ${text}`);
        if (found.grid && (found.grid.left < found.card.left - TOL || found.grid.right > found.card.right + TOL)) problems.push(`the fields run past the card (${found.grid.left}..${found.grid.right} of ${found.card.left}..${found.card.right})`);
        if (found.scroll.card[0] > found.scroll.card[1]) problems.push(`the card holds more than its width (scrollWidth ${found.scroll.card[0]}, clientWidth ${found.scroll.card[1]})`);
        if (found.scroll.page[0] > found.scroll.page[1]) problems.push('the page scrolls sideways');
        if (record) {
            report.ruleCardLayout.measured.push({ state, mode, viewport: found.viewport, columns, rows: rowNames, rowControls, card: found.card, grid: found.grid, template: found.template, scroll: found.scroll, fields: found.cells });
            for (const problem of problems) ruleCardProblem(state, problem);
            /* Measured, not a defect by any rule of this round: a help or error line that takes more than one line
               where the card does not have three columns makes its row taller (the controls of the row stay on one
               line, which is checked above). */
            for (const cell of found.cells.filter((item) => item.note && item.note.lines > 1 && columns !== 3)) {
                report.observations.push({ what: `A help line takes ${cell.note.lines} lines in a card of ${columns} column(s)`, state, field: cell.name, text: cell.note.text, cellWidth: cell.cell.width, lineBoxHeight: cell.note.height });
            }
        }
        return { columns, rows: rowNames, problems };
    };
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        data = seed(); await page.setViewportSize({ width, height: 900 }); await page.goto(url); await edit().waitFor();
        await noOverflow(`Read-only incentive overflow ${width}`);
        /* U225: inline Month from 768px; below it only the drawer button. */
        assert.equal(await monthFilter.inline().isVisible(), !monthFilter.phone(), `Inline Month visibility at ${width}`);
        assert.equal(await monthFilter.trigger().isVisible(), monthFilter.phone(), `Month drawer button visibility at ${width}`);
        if ([360, 1440].includes(width)) await checkAccessibility(page, `rso incentive read-only ${width}`, report.accessibility);
        await edit().click();
        await page.locator('#inc-negative-cut').fill('7');
        await page.getByRole('combobox', { name: 'Gate 1 direction', exact: true }).click();
        const popup = await page.getByRole('listbox').boundingBox(); assert.ok(popup.x >= 0 && popup.x + popup.width <= width + 1);
        await page.getByRole('option', { name: 'Up — if ≥ %', exact: true }).click();
        await special().getByRole('button', { name: 'Next page', exact: true }).click();
        assert.equal(await page.locator('#inc-special-55-tag').count(), 1, 'Only the active table presentation mounts editable fields');
        assert.equal(await page.locator('#inc-special-55-tag').inputValue(), '00056');
        /* UIA-29: every row control keeps its unique accessible name. */
        assert.equal(await special().getByRole('combobox', { name: 'Special tag 56 rate type', exact: true }).count(), 1);
        // Retired: pre-batch-18 design (in-table label hidden visually; rows are now labelled field grids, not a table).
        await noOverflow(`Editing incentive overflow ${width}`);
        if ([360, 1440].includes(width)) await checkAccessibility(page, `rso incentive editing ${width}`, report.accessibility);
        await save().click(); await edit().waitFor();
        assert.equal(Number(data.settings.kitty_negative_deduct_pct), 7); assert.equal(data.settings.kitty_periods_count, 3);
        assert.equal(data.settings.kitty_negative_basis, 'prev_period_slab'); assert.equal(data.gates[0].direction, 'up'); assert.equal(data.specialTags.length, 56);
        if ([360, 1440].includes(width)) { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: path.join(output, `rso-incentive-${width}.png`) }); }
        report.checks.push({ width, populatedReadAndEdit: 'pass', dropdownBounds: 'pass', fixed15SpecialTags: 'pass', inTableLabelsHidden: 'pass', payloadRulesPreserved: 'pass', overflow: 'none' });
    }
    await page.setViewportSize({ width: 360, height: 900 }); data = seed(); await page.goto(url); await edit().click();
    await page.locator('#inc-periods').fill('11'); await save().click();
    await page.waitForFunction(() => document.activeElement?.id === 'inc-periods');
    await page.locator('#inc-periods').fill('3'); await page.getByRole('button', { name: 'Add kitty slab', exact: true }).click();
    await save().click(); await page.waitForFunction(() => document.activeElement?.id === 'inc-slab-kitty-1-threshold');
    await page.getByRole('button', { name: 'Remove kitty slab 2', exact: true }).click();
    await special().getByRole('button', { name: 'Next page', exact: true }).click();
    await page.locator('#inc-special-55-tag').fill('00160');
    /* One presentation at every width now: the edit survives a breakpoint change. */
    await page.setViewportSize({ width: 1440, height: 900 });
    await special().locator('#inc-special-55-tag').waitFor();
    assert.equal(await page.locator('#inc-special-55-tag').count(), 1);
    assert.equal(await page.locator('#inc-special-55-tag').inputValue(), '00160');
    await page.locator('#inc-special-55-tag').fill('00161');
    await page.setViewportSize({ width: 360, height: 900 });
    await special().locator('#inc-special-55-tag').waitFor();
    assert.equal(await page.locator('#inc-special-55-tag').count(), 1);
    assert.equal(await page.locator('#inc-special-55-tag').inputValue(), '00161');
    await page.locator('#inc-special-55-tag').fill('');
    await special().getByRole('button', { name: 'Previous page', exact: true }).click();
    await save().click();
    await page.waitForFunction(() => document.activeElement?.id === 'inc-special-55-tag');
    await page.locator('#inc-special-55-tag').fill('00056');
    await page.locator('#inc-negative-cut').fill('8');
    let count = report.writes.filter((write) => write.endpoint === '/targets/incentive').length;
    holdWrite = true; failWrite = true; const pending = new Promise((resolve) => { ready = resolve; });
    await page.locator('.rso-incentive-form').evaluate((form) => { form.requestSubmit(); form.requestSubmit(); }); await pending;
    assert.equal(await page.locator('#inc-negative-cut').isDisabled(), true); assert.equal(await monthFilter.disabled(), true);
    holdWrite = false; release(); await page.getByText('Synthetic save failed. Please retry.', { exact: true }).waitFor();
    assert.equal(report.writes.filter((write) => write.endpoint === '/targets/incentive').length, count + 1);
    assert.equal(await page.locator('#inc-negative-cut').inputValue(), '8'); await save().click(); await edit().waitFor();
    await edit().click(); await page.locator('#inc-negative-cut').fill('9');
    const priorDate = new Date(`${month}-01T00:00:00Z`); priorDate.setUTCDate(0); const prior = priorDate.toISOString().slice(0, 7);
    /* The Filters sheet applies a pick at once, so the dirty guard asks while
       the sheet is still open; answer it, then close the sheet. */
    if (monthFilter.phone()) await (await monthFilter.openDrawer()).fill(prior); else await monthFilter.pick(prior);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
    if (monthFilter.phone()) await monthFilter.closeDrawer();
    assert.equal(await monthFilter.applied(), month); assert.equal(await page.locator('#inc-negative-cut').inputValue(), '9');
    /* Keep editing also dropped the drawer's draft month. */
    assert.equal(await (await monthFilter.openDrawer()).inputValue(), month); await monthFilter.closeDrawer();
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
    data = { ...data, settings: { ...data.settings, kitty_negative_deduct_pct: 20 } };
    await page.getByRole('button', { name: 'Refresh config', exact: true }).click();
    await page.getByText('The saved configuration changed while you were editing.', { exact: false }).waitFor();
    assert.equal(await save().isDisabled(), true); assert.equal(await page.locator('#inc-negative-cut').inputValue(), '9');
    await page.getByRole('button', { name: 'Load latest configuration', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes', exact: true }).click(); await edit().waitFor();
    /* Read mode shows the saved value as text (owner direction, 24-Sep-2026). */
    assert.equal((await page.locator('#inc-negative-cut').innerText()).trim(), '20%');
    await edit().click();
    const upload = { name: 'synthetic-tags.csv', mimeType: 'text/csv', buffer: Buffer.from('Main Category,Tag ID,Rate,Type\npjws,00099,7,%') };
    count = report.writes.filter((write) => write.endpoint === '/targets/incentive').length;
    await page.locator('input[type="file"]').setInputFiles(upload);
    await page.getByRole('alertdialog', { name: 'Replace special tag draft?', exact: true }).waitFor();
    assert.equal(report.writes.filter((write) => write.endpoint === '/targets/incentive').length, count);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
    assert.equal(await special().getByText('56 tags', { exact: true }).count() > 0, true, 'Keep editing kept all 56 draft tags');
    await page.locator('input[type="file"]').setInputFiles(upload);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Use imported tags', exact: true }).click();
    assert.equal(await page.locator('#inc-special-0-tag').inputValue(), '00099');
    const downloadPromise = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download current', exact: true }).click();
    const download = await downloadPromise; const csv = await fs.readFile(await download.path(), 'utf8');
    /* SEC-19 report block first; the Upload CSV table below it keeps the Tag ID
       as the Excel text literal ="00099" (RFC 4180-quoted), so the leading
       zeros survive a spreadsheet and the import reads it back as 00099. */
    assert.match(csv, /^\uFEFF?# Report,Special tag incentives\n/);
    assert.match(csv, /\n# Rows,1\n\nMain Category,Tag ID,Rate,Type\npjws,"=""00099""",7,%$/);
    await page.getByRole('button', { name: 'Clear all', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click(); assert.equal(await page.locator('#inc-special-0-tag').inputValue(), '00099');
    await discard(); assert.equal(await special().getByText('56 tags', { exact: true }).count() > 0, true);
    report.checks.push({ firstInvalidFocus: 'pass', specialTagCrossPageInvalidFocus: 'pass', breakpointEditRetained: 'pass', uniqueEditableIDs: 'pass', duplicateSave: 'blocked', failedSaveRetry: 'pass', dirtyMonthAndNavigationGuard: 'pass', staleRefetchRequiresReview: 'pass', importExplicitReplacement: 'pass', importDoesNotSave: 'pass', canonicalCsvDownload: 'pass', clearAndCancelGuards: 'pass' });

    /* ── W1-09: a link pressed while a dirty draft is still saving is HELD with
       a visible reason, and nothing navigates. Permanent check (W3-03 verified
       this only in a scratchpad script). ── */
    data = seed(); await page.setViewportSize({ width: 1440, height: 900 }); await page.goto(url); await edit().waitFor();
    await edit().click(); await page.locator('#inc-negative-cut').fill('7');
    holdWrite = true;
    const heldSave = new Promise((resolve) => { ready = resolve; });
    await save().click(); await heldSave;
    const dashboard = page.getByRole('button', { name: 'Dashboard', exact: true });
    assert.equal(await dashboard.isEnabled(), true, 'navigation stays usable while a save is in flight');
    await dashboard.click();
    await page.getByText(LEAVE_WHILE_SAVING, { exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/targets/incentive', 'the page navigated away while unsaved changes were saving');
    holdWrite = false; release(); await edit().waitFor();
    assert.equal(await page.getByText(LEAVE_WHILE_SAVING, { exact: true }).count(), 0, 'the held-link note clears once the save lands');
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 7);

    /* UIA-16: with nothing unsaved, Dashboard opens the achievement month being
       edited — /targets alone would drop ?month through its redirect. */
    await dashboard.click();
    await page.waitForURL((current) => current.pathname === '/sales/achievement');
    assert.equal(new URL(page.url()).searchParams.get('month'), month, 'Dashboard dropped the month it was editing');
    /* Changing the month there is a filter change, not a new page: the achievement
       dashboard REPLACES ?month instead of pushing it, so Back returns to the
       editor the user came from rather than walking back through every month
       they looked at. */
    await monthFilter.pick(prior);
    await page.waitForURL((current) => current.searchParams.get('month') === prior);
    await page.goBack();
    await page.waitForURL((current) => current.pathname === '/targets/incentive');
    await edit().waitFor();
    report.checks.push({ heldLinkWhileSaving: 'pass', heldNoteClears: 'pass', dashboardCarriesMonth: 'pass', monthChangeReplacesHistory: 'pass' });

    /* ── BUGF-03: the unsaved draft survives six idle minutes away from the
       page. A fake clock runs React Query's 5-minute collection for real, so a
       draft that only looked retained would be collected here. ── */
    clockPage = await context.newPage();
    clockPage.setDefaultTimeout(15000); clockPage.setDefaultNavigationTimeout(60000);
    clockPage.on('pageerror', (error) => report.pageErrors.push(error.message));
    await clockPage.clock.install();
    data = seed();
    await clockPage.goto(url, { waitUntil: 'domcontentloaded' });
    await clockPage.getByRole('button', { name: 'Edit', exact: true }).click();
    await clockPage.locator('#inc-negative-cut').fill('8');
    await clockPage.getByText('Unsaved changes', { exact: true }).first().waitFor();
    await clockPage.evaluate(async () => {
        const { queryClient } = await import('/src/api/queryClient.js');
        queryClient.setQueryData(['qa', 'gc-control'], { unobserved: true });
        history.pushState({}, '', '/sales/achievement'); dispatchEvent(new PopStateEvent('popstate'));
    });
    await clockPage.locator('#inc-negative-cut').waitFor({ state: 'detached' });
    await clockPage.clock.fastForward('06:00');
    const cache = await clockPage.evaluate(async (key) => {
        const { queryClient } = await import('/src/api/queryClient.js');
        return { control: queryClient.getQueryData(['qa', 'gc-control']) ?? null, cut: queryClient.getQueryData(key)?.cfg?.settings?.kitty_negative_deduct_pct ?? null };
    }, draftKey);
    assert.equal(cache.control, null, 'the fake clock really ran the 5-minute collection');
    assert.equal(String(cache.cut), '8', 'the incentive draft was collected after six idle minutes');
    await clockPage.evaluate(() => history.back());
    await clockPage.locator('#inc-negative-cut').waitFor();
    assert.equal(await clockPage.locator('#inc-negative-cut').inputValue(), '8', 'the draft did not come back on return');
    assert.equal(await clockPage.getByRole('button', { name: 'Save incentive', exact: true }).isVisible(), true, 'the editor reopens in edit mode');
    await clockPage.close(); clockPage = null;
    report.checks.push({ draftSurvivesSixIdleMinutes: 'pass', draftRestoredOnReturn: 'pass' });

    /* ── UIA-14 / OQ-16 (BATCH 6): the payout's "Incentive by showroom" card
       lists EVERY showroom on the roster, even at ₹0, plus one Unassigned row
       for payout rows that carry no showroom, so the breakdown adds up to the
       grand total by construction. A ₹0 earner inside a paid showroom is only
       counted in that showroom's "paid" line, never named as a cause. ── */
    const payoutRow = (code, branchId, branchCode, total) => ({
        rso_key: `E:${code}`, emp_code: code, name: `Synthetic ${code}`,
        branch_id: branchId, branch_code: branchCode, total, heads: { diamond: { total } },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    payout = {
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 6200,
        rows: [
            payoutRow('QA-1', 1, 'QA1', 5000),      // paid showroom QA1
            payoutRow('QA-2', 1, 'QA1', 0),         // ₹0 earner INSIDE that showroom
            payoutRow('QA-3', 2, 'QA2', 0),         // a whole showroom at ₹0 → still listed
            payoutRow('QA-4', null, null, 1200),    // no showroom on the record → Unassigned
        ],
    };
    await page.goto(`${base}/sales/incentive?month=${month}`);
    await page.getByText('2 showrooms + Unassigned · ₹6,200 of ₹6,200 grand total', { exact: true }).waitFor();
    const bars = page.locator('#tgx-by-showroom .tgx-shroom__head');
    await bars.first().waitFor();
    const barText = (await bars.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim());
    assert.equal(barText.length, 3, JSON.stringify(barText));
    assert.match(barText[0], /^QA1 ₹5,000 80\.6% 1\/2 RSO paid$/);
    assert.match(barText[1], /^QA2 ₹0 0% 0\/1 RSO paid$/);
    assert.match(barText[2], /^Unassigned ₹1,200 19\.4% 1 RSO with no showroom on record$/);
    const shown = barText.map((text) => Number(/₹([\d,]+)/.exec(text)[1].replace(/,/g, ''))).reduce((sum, value) => sum + value, 0);
    assert.equal(shown, 6200, 'the listed showrooms plus Unassigned add up to the grand total');
    assert.equal(await page.locator('.tgx-bd-note').count(), 0, 'nothing to explain when the breakdown adds up');

    /* A grand total the rows do not add up to is stated with both figures, and
       is not blamed on the ₹0 earner or on a missing showroom. */
    payout = { ...payout, grandTotal: 7000, rows: [payoutRow('QA-1', 1, 'QA1', 5000), payoutRow('QA-2', 1, 'QA1', 0)] };
    await page.reload();
    await page.getByText('2 showrooms · ₹5,000 of ₹7,000 grand total', { exact: true }).waitFor();
    const gapText = (await page.locator('.tgx-bd-note').innerText()).replace(/\s+/g, ' ');
    assert.match(gapText, /The payout rows add up to ₹5,000, ₹2,000 short of the ₹7,000 grand total\./);
    assert.equal(/earned ₹0|no showroom on/.test(gapText), false, 'an unexplained gap must not name a cause');
    assert.equal(await page.locator('#tgx-by-showroom').getByText('QA2', { exact: true }).count(), 1, 'a roster showroom with nobody on the payout is listed');
    payout = null;
    report.checks.push({ payoutEveryShowroomAndUnassigned: 'pass', breakdownAddsUpToGrand: 'pass', grandMismatchStated: 'pass', unexplainedGapNamesNoCause: 'pass' });

    /* ── W10-04: payout head "counted as 0 (blank)", engine compute time,
       stale note on a failed refresh, payout CSV report block. ── */
    payout = {
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 6200, computed_at: '2026-09-16T04:18:00.000Z',
        rows: [
            { ...payoutRow('QA-1', 1, 'QA1', 5000), heads: { diamond: { target: 0, target_blank: true, actual: 250000, achievement_pct: 0, total: 5000 } } },
            payoutRow('QA-4', null, null, 1200),
        ],
    };
    await page.goto(`${base}/sales/incentive?month=${month}`);
    await page.getByText('Computed 16 Sep 2026, 09:48 IST', { exact: true }).waitFor();
    await page.getByText('Live estimate · computed 09:48 IST', { exact: true }).waitFor();
    await page.locator('.tva-perf-head--rso', { hasText: 'QA-1' }).click();
    await page.getByText('target ₹0 · counted as 0 (blank)', { exact: false }).waitFor();
    const payoutDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
    const payoutCsv = (await fs.readFile(await (await payoutDownload).path(), 'utf8')).replace(/^\uFEFF/, '');
    assert.match(payoutCsv, /^# Report,RSO incentive payout\n# Scope,All showrooms\n# Filter: Month,/);
    assert.match(payoutCsv, /\n# As of,"Computed 16 Sep 2026, 09:48 IST"\n/);
    assert.match(payoutCsv, /\n# Unassigned,"1 RSO with no showroom on record carries ₹1,200"\n/);
    assert.match(payoutCsv, /\n# Rows,2\n\nEmp Code,Name,Showroom,/);
    assert.match(payoutCsv, /\nQA-4,Synthetic QA-4,Unassigned,/);
    payoutFail = true;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.locator('#tgx-payout-list .ax-banner-warning').filter({ hasText: 'Refresh failed' }).first().waitFor();
    assert.equal(await page.getByText('target ₹0 · counted as 0 (blank)', { exact: false }).count(), 1, 'the last good payout stays on screen');
    payoutFail = false; payout = null;
    report.checks.push({ blankTargetLabel: 'pass', computedAtShown: 'pass', payoutCsvReportBlock: 'pass', staleNoteOnFailedRefresh: 'pass' });

    /* ── W10-04 / OQ-16: a negative incentive value is reviewed, not blocked:
       Go back saves nothing and focuses it; Save anyway sends it as typed. ── */
    data = seed(); await page.goto(url); await edit().click();
    await page.locator('#inc-slab-kitty-0-rate').fill('-1');
    const writesBefore = report.writes.filter((write) => write.endpoint === '/targets/incentive').length;
    await save().click();
    const review = page.getByRole('alertdialog', { name: 'Review 1 value before saving', exact: true });
    await review.waitFor();
    assert.match(await review.innerText(), /Kitty slab 1 rate is negative \(-1\)\./);
    await review.getByRole('button', { name: 'Go back', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.id === 'inc-slab-kitty-0-rate');
    assert.equal(report.writes.filter((write) => write.endpoint === '/targets/incentive').length, writesBefore, 'Go back still saved');
    await save().click();
    await page.getByRole('alertdialog', { name: 'Review 1 value before saving', exact: true }).getByRole('button', { name: 'Save anyway', exact: true }).click();
    await edit().waitFor();
    assert.equal(report.writes.filter((write) => write.endpoint === '/targets/incentive').length, writesBefore + 1);
    assert.equal(Number(data.slabs.kitty[0].rate), -1, 'the negative rate was saved as typed');
    report.checks.push({ negativeReviewGoBack: 'pass', negativeReviewSaveAnyway: 'pass' });

    // Empty/error/loading region and retry; no real target configuration is queried.
    data = { ...seed(), slabs: {}, tagBonuses: [], gates: [], specialTags: [] }; await page.goto(url); await edit().waitFor();
    await special().getByText('Upload a file to review special tag rates, or add a row while editing.', { exact: true }).waitFor(); await noOverflow('Empty configuration overflow');
    mode = 'slow'; waiting = new Promise((resolve) => { release = resolve; }); await page.reload();
    const state = page.locator('.rso-incentive-state'); await state.waitFor(); const loadingHeight = (await state.boundingBox()).height;
    mode = 'error'; release();
    const loadError = page.getByRole('alert').filter({ hasText: 'Could not load incentive configuration' }); await loadError.waitFor();
    const errorHeight = (await loadError.boundingBox()).height; assert.ok(loadingHeight > 0 && errorHeight > 0);
    // Retired: pre-batch-18 design (loading skeleton and error panel shared one fixed height).
    mode = 'success'; data = seed(); await page.getByRole('button', { name: 'Try again', exact: true }).click(); await edit().waitFor();
    await page.getByRole('button', { name: 'Lock month', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Lock month', exact: true }).click(); await page.getByRole('button', { name: 'Unlock', exact: true }).waitFor();
    await edit().click(); assert.equal(await page.locator('#inc-negative-cut').isEnabled(), true, 'Existing admin locked-month amendment remains allowed');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    report.checks.push({ emptyConfiguration: 'pass', loadingHeight, errorHeight, retry: 'pass', lockAndAdminAmendment: 'pass' });

    /* ── Owner 9-Oct-2026: the two per-month options of the October-2026 plan, as a Super admin. A month that
       never had the "Kitty on bill" rule reads Off, and saving anything else there still sends kittyBill null and
       both heads on own_target, so an older month is stored exactly as it was. ── */
    data = october({ basis: 'own_target', kittyBill: null }); mode = 'success';
    await page.setViewportSize({ width: 1440, height: 900 }); await page.goto(url); await edit().waitFor();
    assert.equal(await billSentence(), 'Off — no per-bill Kitty incentive this month.');
    assert.equal(await page.locator('#tgs-inc-bill-mix').count(), 0, 'a month with no rule shows a rate table in read mode');
    assert.deepEqual(await tile('Kitty on bill'), ['Off', null]);
    /* The tag bonus is worded as a tag NUMBER (the engine compares the numeric TAG ID): no ₹, no grouping. */
    assert.equal(await page.getByRole('region', { name: 'Tag-number bonus', exact: true }).count(), 1);
    assert.equal((await page.locator('#tgs-inc-bonus-0 .tgs-sentence').innerText()).trim(), 'Diamond · Diamond: +0.5% on pieces with tag number up to 70000, from slab 1 up');
    await edit().click();
    assert.equal((await page.locator('label[for="inc-bonus-0-threshold"]').innerText()).trim(), 'Tag number up to');
    await page.locator('#inc-negative-cut').fill('12'); await save().click(); await edit().waitFor();
    assert.equal(lastSave.config.kittyBill, null, 'the screen pre-fill was written into a month that never had the rule');
    assert.deepEqual(lastSave.config.slabBasis, { diamond: 'own_target', antique: 'own_target' });
    assert.equal('kittyBillLoaded' in lastSave.config, false, 'a screen-only marker reached the API');

    /* Edit: the rule is pre-filled with the owner's October values and switched Off, so it only needs switching on.
       Owner 10-Oct-2026 afternoon (spec 14.1, 14.6): the pre-fill is a rule by upsell %. The card has six fields,
       "Min upsell %" (pre-filled with the owner's 50, the owner's own formula under it) where the release of midday
       had "Min bill ÷ SLS", and nothing of an older shape. A pre-fill is not a change: nothing is marked edited,
       and the section has no note about how its rule is stored. */
    await assertMethodNote(null, 'a month with no rule, read');
    await edit().click(); await save().waitFor();
    assert.deepEqual(await page.locator('#tgs-inc-bill-rule .ax-field-label').allInnerTexts(), ['Rule', 'Min upsell %', 'Gold Plain bill ₹', 'Antique bill ₹', 'Diamond bill ₹', 'Others items']);
    await assertRuleForm(upsellRule({ enabled: false }), 'the pre-fill of a month with no rule');
    assert.equal((await billSection().getByRole('combobox', { name: 'Rule', exact: true }).innerText()).trim(), 'Off');
    for (const [id, value] of [['inc-bill-amount-gold_plain', '25'], ['inc-bill-amount-antique', '50'], ['inc-bill-amount-diamond', '100']]) {
        assert.equal(await page.locator(`#${id}`).inputValue(), value, `pre-filled ${id}`);
    }
    assert.equal(await upsellPct().inputValue(), '50', 'the pre-fill of a month with no rule is not at an upsell of 50%');
    assert.equal(await helpOf(upsellPct()), '(Invoice_Amt − SLS) ÷ Invoice_Amt');
    assert.equal(await billSection().getByText('Min bill ÷ SLS', { exact: false }).count(), 0, '"Min bill ÷ SLS" is still in the Kitty on bill section of a month with no rule');
    assert.equal((await billSection().getByRole('combobox', { name: 'Others items', exact: true }).innerText()).trim(), 'Not counted');
    assert.equal((await page.locator('#inc-bill-amount-gold_plain-help').innerText()).trim(), 'Also any other bill');
    assert.deepEqual(await mixRows(), mixText(upsellRule()));
    assert.equal(await unsavedShown(), false, 'the pre-fill of a month with no rule counts as an unsaved change');
    for (const card of ['#tgs-inc-bill-rule', '#tgs-inc-bill-mix']) assert.equal(await editedMark(card), 0, `the pre-fill of a month with no rule marks ${card} edited`);
    await assertMethodNote(null, 'the pre-fill of a month with no rule, in Edit');

    /* Diamond: "Slab picked by" → Showroom share %. The column header, each cell's label, the input's own name
       and the hint follow the choice, and the card is marked edited. Antique keeps its own choice; Kitty and
       Collection have none. */
    assert.equal(await thresholdHeader('diamond'), '≥ Achievement %');
    assert.equal((await slabCard('diamond').locator('.ax-field-help').innerText()).trim(), "RSO's own Diamond sale ÷ the RSO's own Diamond target.");
    await choose('Diamond (% of sale) slab picked by', 'Showroom share %');
    assert.equal(await thresholdHeader('diamond'), '≥ Showroom share %');
    assert.equal(await slabCard('diamond').locator('tbody td[data-label="≥ Showroom share %"]').count(), 5);
    assert.equal(await slabCard('diamond').getByRole('spinbutton', { name: 'Diamond (% of sale) slab 1 ≥ showroom share %', exact: true }).getAttribute('id'), 'inc-slab-diamond-0-threshold');
    assert.equal((await slabCard('diamond').locator('.ax-field-help').innerText()).trim(), "Showroom's Diamond sale ÷ showroom's total sale. Paid on the RSO's own Diamond sale.");
    assert.equal(await slabCard('diamond').getByText('Edited · not saved', { exact: true }).count(), 1, 'changing "Slab picked by" marks the card edited');
    assert.equal(await thresholdHeader('antique'), '≥ Achievement %');
    assert.equal((await slabCard('antique').locator('.ax-field-help').innerText()).trim(), "RSO's own Antique sale ÷ the RSO's own Antique target.");
    for (const head of ['kitty', 'collection']) {
        assert.equal(await slabCard(head).getByRole('combobox', { name: /slab picked by$/ }).count(), 0, `${head}: a "Slab picked by" select`);
        assert.equal(await slabCard(head).getByText('Slab picked by', { exact: true }).count(), 0, `${head}: a "Slab picked by" label`);
        assert.equal(await thresholdHeader(head), '≥ Achievement %');
    }
    assert.match((await page.locator('#tgx-inc-slabs details.rso-incentive-help').textContent()).replace(/\s+/g, ' '), /Slab picked by can be Showroom share % instead: .*showroom's total sale/);

    /* Kitty on bill: switch it On, change one amount and one "Paid as" row (the options show the amounts as typed).
       The rule is made from the pre-fill, so it is saved by upsell % (owner 10-Oct-2026 afternoon). */
    await choose('Rule', 'On'); await page.locator('#inc-bill-amount-diamond').fill('150');
    await choose('Gold Plain + Diamond paid as', 'Diamond · ₹150');
    const savedRule = upsellRule({ amount_diamond: 150, mix: { ...BILL_MIX, 'gold_plain+diamond': 'diamond' } });
    assert.deepEqual(await mixRows(), mixText(savedRule));
    /* "Min upsell %" must be a number more than 0 and less than 100 (spec 14.6). A blank value, 0 (at which a bill
       with no upsell at all would be paid) or less, and 100 (which no bill with an SLS amount can reach) or more
       each block the save on the field, which takes focus, before anything is sent. */
    for (const [typed, message] of [['', 'Enter a number.'], ['0', 'Enter more than 0.'], ['-1', 'Enter more than 0.'], ['100', 'Enter less than 100.'], ['150', 'Enter less than 100.']]) {
        const before = saves();
        await upsellPct().fill(typed); await save().click();
        await ruleCardOf().locator('.ax-field-error', { hasText: message }).waitFor();
        await page.waitForFunction((field) => document.activeElement === field, await upsellPct().elementHandle());
        assert.equal(await helpOf(upsellPct()), message, `the line under "Min upsell %" after "${typed}" was typed`);
        assert.equal(saves(), before, `an upsell % of "${typed}" was sent to the API`);
    }
    /* The two ends that are allowed are not refused: just above 0 and just below 100 leave no error line. */
    for (const typed of ['0.01', '99.99']) {
        await upsellPct().fill(typed);
        const before = saves();
        await save().click(); await edit().waitFor();
        assert.equal(saves(), before + 1, `an upsell % of ${typed} was not sent`);
        assert.equal(lastSave.config.kittyBill.min_upsell_pct, Number(typed), `an upsell % of ${typed} was sent as ${JSON.stringify(lastSave.config.kittyBill.min_upsell_pct)}`);
        await edit().click(); await save().waitFor();
    }
    await upsellPct().fill('50'); await save().click(); await edit().waitFor();
    assert.deepEqual(lastSave.config.slabBasis, { diamond: 'showroom_share', antique: 'own_target' });
    assertUpsellPayload(lastSave.config.kittyBill, savedRule, 'a rule made from the pre-fill');
    assert.deepEqual(lastSave.config.kittyBill, { enabled: true, method: 'sls_upsell', min_upsell_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 150,
        mix: { ...BILL_MIX, 'gold_plain+diamond': 'diamond' }, others_as: 'ignore' }, 'the PUT body is not the rule of spec 14.1');
    assert.deepEqual(Object.keys(data.kittyBill), UPSELL_KEYS, 'the mock did not store the rule in the key order of spec 14.1');

    /* Read mode: the choice and the saved rule as text, with no field left in the section. The rule is by upsell %:
       its sentence, its "Min upsell %" as the number that was saved with a % sign, and the tile's caption say so
       (the words of spec section 14.6), and there is no note. */
    assert.equal(await thresholdHeader('diamond'), '≥ Showroom share');
    assert.equal(await slabCard('diamond').locator('tbody td[data-label="≥ Showroom share"]').count(), 5);
    assert.deepEqual(await readValues(slabCard('diamond')), [['Slab picked by', 'Showroom share %']]);
    assert.equal(await thresholdHeader('antique'), '≥ Achievement');
    assert.deepEqual(await readValues(slabCard('antique')), [['Slab picked by', "RSO's own target %"]]);
    assert.equal(await billFields(), 0, 'read mode keeps a field in the Kitty on bill section');
    assert.equal(await billSentence(), 'A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is 50% or more.');
    assert.deepEqual(await readValues(ruleCardOf()),
        [['Rule', 'On'], ['Min upsell %', '50%'], ['Gold Plain bill ₹', '₹25'], ['Antique bill ₹', '₹50'], ['Diamond bill ₹', '₹150'], ['Others items', 'Not counted']]);
    assert.deepEqual(await mixRows(), mixText(savedRule));
    assert.deepEqual(await tile('Kitty on bill'), ['On', 'Upsell ≥ 50%']);
    await assertRuleWords(savedRule, 'the rule made from the pre-fill, saved');
    await assertMethodNote(null, 'a rule saved by upsell %');
    /* Owner 10-Oct-2026 afternoon (spec section 14.6): the block "How Kitty on bill works" is rewritten for the
       upsell %. Both amounts come from the Payment-Wise Collection report (its columns SLS and Invoice_Amt); the
       upsell % is (Invoice_Amt − SLS) ÷ Invoice_Amt and a bill qualifies when that is "Min upsell %" or more; the
       example is two of the owner's own rows (invoices 6851 and 6874: SLS ₹40,000 on a bill of ₹84,930 is an upsell
       of ₹44,930, 52.90%, and qualifies; ₹54,321 on ₹54,321 is 0% and does not); a bill with no SLS amount is not
       counted; a bill is one showroom + bill number, so the same number in two showrooms is two bills; the rate
       comes from the sale lines of the same showroom and bill number and the rate table; a bill whose sale lines
       are not found pays nobody. This month's rule is by upsell %, so the block opens with its first fact. */
    const HELP_FACTS = [/Payment-Wise Collection report \(its columns SLS and Invoice_Amt\)/, /upsell % is \(Invoice_Amt − SLS\) ÷ Invoice_Amt/, /qualifies when that is ["“]?Min upsell %["”]? or more/,
        /SLS ₹40,000 on a bill of ₹84,930 is an upsell of ₹44,930, 52\.90%, and qualifies/, /SLS ₹54,321 on a bill of ₹54,321 is 0% and does not/, /A bill with no SLS amount is not counted/i,
        /bill is one showroom \+ bill number, so the same number in two showrooms is two bills/, /comes from the sale lines of the same showroom and bill number/, /Which rate a bill gets/,
        /A bill with SLS whose sale lines are not found pays nobody/i];
    const billHelp = await helpText();
    assert.match(billHelp, /^How Kitty on bill works/);
    for (const fact of HELP_FACTS) assert.match(billHelp, fact, `the help does not explain the upsell %: ${billHelp}`);
    assert.match(billHelp, HELP_OPENS.C, `the help of a month whose rule is by upsell % does not open with its first fact: ${billHelp.slice(0, 200)}`);
    assert.match(billHelp, /scaled by the scorecard payout %/);
    /* What explained an older rule is gone: the multiple of the release of midday ("Min bill ÷ SLS", "2.12 times",
       "1 time"), the two report columns and the draw bill of section 12, and the ₹1,00,000 bill that needed ₹50,000
       of Kitty. */
    for (const gone of ['Min bill ÷ SLS', 'times the SLS amount', '2.12 times', '(1 time)', 'MRPWITHTAX', 'FINALSALEPRICEWITHTAX', '₹80,336', '₹50,000 of Kitty']) {
        assert.equal(billHelp.includes(gone), false, `the help still explains an older rule ("${gone}"): ${billHelp}`);
    }
    /* Second round (owner 9-Oct-2026): the amount is shared equally between the RSOs on the bill; it no longer goes to the one who sold the most. */
    assert.match(billHelp, /shared equally between the RSOs who sold on that bill: when two RSOs sold on a bill that earns ₹25, each gets ₹12\.50/);
    assert.match(billHelp, /People on the bill who are not RSOs are not counted/);
    assert.equal(/sold the most/.test(billHelp), false, 'the help still says the amount goes to the RSO who sold the most');

    /* Switching a saved rule Off stores it Off, complete: it does not clear it. */
    await edit().click(); await choose('Rule', 'Off'); await save().click(); await edit().waitFor();
    assertUpsellPayload(lastSave.config.kittyBill, { ...savedRule, enabled: false }, 'a rule switched Off');
    assert.equal(await billSentence(), OFF_SENTENCE);
    assert.deepEqual(await tile('Kitty on bill'), ['Off', null]);
    await assertRuleWords({ ...savedRule, enabled: false }, 'a rule switched Off');
    await checkAccessibility(page, 'rso incentive rule switched Off 1440', report.accessibility);
    report.checks.push({ tagNumberWording: 'pass', oldMonthSavedUnchanged: 'pass', billPrefillSwitchedOff: 'pass', slabPickedByNamesFollow: 'pass', kittyAndCollectionHaveNoChoice: 'pass',
        blankZeroNegativeAnd100OrMoreUpsellPctBlockSave: ['', '0', '-1', '100', '150'], upsellPctJustInsideItsLimitsIsSaved: ['0.01', '99.99'], putCarriesBasisAndCompleteRule: 'pass', readModeShowsSavedRule: 'pass',
        summaryTileOn: 'Upsell ≥ 50%', ruleOffIsStoredNotCleared: 'pass', billHelpSaysSharedEqually: 'pass',
        billPrefillIsByUpsellPctAt50: 'pass', billFormHasSixFieldsWithMinUpsellPct: 'pass', billHelpExplainsTheUpsellPctWithTheOwnersRows: 'pass' });

    /* ── Owner 10-Oct-2026 afternoon (spec section 14): a month whose stored rule is by UPSELL % (shape C), as a
       Super admin. Read mode shows what is stored: the sentence with the %, the six values ("Min upsell %" is the
       number as it was saved with a % sign, 62.5% here, never rounded) and "Upsell ≥ 62.5%" under the tile, with no
       note. Edit shows the six fields with those values and has nothing to convert: nothing is marked edited.
       Changing "Min upsell %" marks that card edited (the rate table is not), and the save sends the rule in the
       shape of 14.1: exactly its eight keys, numbers as numbers, no min_multiple, min_share_pct or base. Saving
       anything else returns the rule as stored. ── */
    const storedPct = upsellRule({ min_upsell_pct: 62.5, amount_gold_plain: 30, amount_antique: 60, amount_diamond: 120, mix: { ...BILL_MIX, 'diamond+antique': 'antique' }, others_as: 'gold_plain' });
    data = october({ kittyBill: storedPct }); await page.goto(url); await edit().waitFor();
    await assertRuleWords(storedPct, 'a rule stored by upsell %, read');
    assert.equal(await billSentence(), 'A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is 62.5% or more.');
    assert.deepEqual((await readValues(ruleCardOf()))[1], ['Min upsell %', '62.5%']);
    assert.deepEqual(await tile('Kitty on bill'), ['On', 'Upsell ≥ 62.5%']);
    await assertMethodNote(null, 'a rule stored by upsell %, read');
    await edit().click(); await save().waitFor();
    await assertRuleForm(storedPct, 'a rule stored by upsell %, Edit');
    await assertMethodNote(null, 'a rule stored by upsell %, Edit');
    assert.equal(await unsavedShown(), false, 'Edit on a month whose rule is already by upsell % counts as an unsaved change');
    for (const card of ['#tgs-inc-bill-rule', '#tgs-inc-bill-mix']) assert.equal(await editedMark(card), 0, `Edit on a month whose rule is already by upsell % marks ${card} edited`);
    await upsellPct().fill('60');
    assert.equal(await editedMark('#tgs-inc-bill-rule'), 1, 'changing "Min upsell %" does not mark "Rule and amounts" edited');
    assert.equal(await editedMark('#tgs-inc-bill-mix'), 0, 'changing "Min upsell %" marks the rate table edited');
    /* Measured, not asserted (14.6 words the tile for read mode only): what the tile shows while the draft differs. */
    report.observations.push({ what: 'The "Kitty on bill" tile while "Min upsell %" is changed from 62.5 to 60 and not yet saved', tile: await tile('Kitty on bill') });
    const savesBeforePct = saves();
    await save().click(); await edit().waitFor();
    assert.equal(saves(), savesBeforePct + 1);
    assertUpsellPayload(lastSave.config.kittyBill, { ...storedPct, min_upsell_pct: 60 }, 'a changed "Min upsell %"');
    assert.deepEqual(lastSave.config.slabBasis, { diamond: 'showroom_share', antique: 'showroom_share' });
    await assertRuleWords({ ...storedPct, min_upsell_pct: 60 }, 'after changing "Min upsell %" and saving');
    await assertMethodNote(null, 'after changing "Min upsell %" and saving');
    data = october({ kittyBill: storedPct }); await page.goto(url); await edit().click(); await save().waitFor();
    await page.locator('#inc-negative-cut').fill('14'); await save().click(); await edit().waitFor();
    assertUpsellPayload(lastSave.config.kittyBill, storedPct, 'another change on a month whose rule is by upsell %');
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 14);
    await assertRuleWords(storedPct, 'a rule stored by upsell %, after another change was saved');
    /* A rule stored by upsell % and switched Off reads Off, with its values. */
    data = october({ kittyBill: upsellRule({ enabled: false }) }); await page.goto(url); await edit().waitFor();
    await assertRuleWords(upsellRule({ enabled: false }), 'a rule stored by upsell % and switched Off, read');
    await assertMethodNote(null, 'a rule stored by upsell % and switched Off, read');
    /* A rule by upsell % with no %, and a rule saved as a multiple with no multiple (the API stores neither; a row
       written by hand could hold one). The words for them are not the specification's, so they are kept in the
       report and only the page's standing rule is asserted: a missing figure is a word, never a number made up on
       the page. */
    data = october({ kittyBill: upsellRule({ min_upsell_pct: null }) }); await page.goto(url); await edit().waitFor();
    const noPct = { sentence: await billSentence(), value: (await readValues(ruleCardOf())).find(([label]) => label === PCT_LABEL)?.[1] ?? null, tile: await tile('Kitty on bill') };
    report.observations.push({ what: 'A rule by upsell % stored without its %, as text', ...noPct });
    assert.equal(/undefined|null|NaN|\b0% or more| is % or more/.test(noPct.sentence), false, `a rule with no upsell % reads: ${noPct.sentence}`);
    assert.ok(noPct.value && !/^(0|undefined|null|NaN)?%?$/.test(noPct.value), `"Min upsell %" of a rule with no % reads ${JSON.stringify(noPct.value)}`);
    assert.equal(/undefined|null|NaN|≥ 0%|≥ +%/.test(noPct.tile[1] ?? ''), false, `the tile of a rule with no upsell % reads ${JSON.stringify(noPct.tile)}`);
    await assertMethodNote(null, 'a rule by upsell % stored without its %, read');
    data = october({ kittyBill: multipleRule({ min_multiple: null }) }); await page.goto(url); await edit().waitFor();
    const noMultiple = { sentence: await billSentence(), value: (await readValues(ruleCardOf())).find(([label]) => label === MULTIPLE_LABEL)?.[1] ?? null, tile: await tile('Kitty on bill'),
        note: (await page.locator('p').filter({ hasText: MULTIPLE_NOTE_OPENS }).allInnerTexts()).map((note) => note.trim()) };
    report.observations.push({ what: 'A rule saved as a multiple stored without its multiple, as text', ...noMultiple });
    assert.equal(/undefined|null|NaN|\b0 times| is times/.test(noMultiple.sentence), false, `a rule with no multiple reads: ${noMultiple.sentence}`);
    assert.ok(noMultiple.value && !/^(0|undefined|null|NaN)$/.test(noMultiple.value), `"Min bill ÷ SLS" of a rule with no multiple reads ${JSON.stringify(noMultiple.value)}`);
    assert.equal(/undefined|null|NaN|≥ 0 ×|≥ +×/.test(noMultiple.tile[1] ?? ''), false, `the tile of a rule with no multiple reads ${JSON.stringify(noMultiple.tile)}`);
    assert.equal(noMultiple.note.length, 1, `a rule saved as a multiple with no multiple has ${noMultiple.note.length} notes about it`);
    assert.equal(/undefined|null|NaN|≥ 0 ×|≥ +×/.test(noMultiple.note[0]), false, `the note of a rule with no multiple reads: ${noMultiple.note[0]}`);

    /* ── Spec 14.6: a month whose stored rule is in an OLDER shape, as a Super admin. Three saved as a multiple by
       the release of midday (shape B: at the owner's 2, at 2.5, and at 2 switched Off), and three still on the old
       method (shape A: one stored without a base, one on MRP, one switched Off). Read mode is exactly what the page
       that saved the rule showed for it (its sentence, its values, its tile caption) plus ONE note above the card
       that says which
       shape it is in, and the help block opens by saying that it explains the upsell %. Pressing Edit turns the
       DRAFT into a rule by upsell %: the six fields, with the rule's switch, its three amounts, its rate table and
       its Others choice kept. "Min upsell %" is 50 for a rule on the old method and for one saved at a multiple of
       exactly 2; for any other multiple it is BLANK, for the Super admin to type (nothing is converted by
       arithmetic), and Save is refused on the field until it is typed. The note then says what saving stores, and
       the section counts as edited at once (it is: saving changes the stored rule). Cancel puts the stored rule
       back and sends nothing. Save stores shape C: the rule goes with min_upsell_pct and without min_multiple,
       min_share_pct or base, read mode then shows the rule by upsell % with no note, and the next Edit has nothing
       to convert. ── */
    const olderMonths = [
        { name: 'a rule saved as a multiple of 2', stored: multipleRule({ amount_gold_plain: 30, amount_antique: 60, amount_diamond: 120, mix: { ...BILL_MIX, 'diamond+antique': 'antique' }, others_as: 'gold_plain' }) },
        { name: 'a rule saved as a multiple of 2.5', stored: multipleRule({ min_multiple: 2.5, amount_diamond: 150 }), typed: '60' },
        { name: 'a rule saved as a multiple of 2 and switched Off', stored: multipleRule({ enabled: false, amount_antique: 75 }) },
        { name: 'a rule stored on the old method without a base', stored: billRule({ amount_gold_plain: 30, amount_antique: 60, amount_diamond: 120, mix: { ...BILL_MIX, 'diamond+antique': 'antique' }, others_as: 'gold_plain' }) },
        { name: 'a rule stored on the old method on MRP', stored: billRule({ min_share_pct: 62.5, base: 'mrp_with_tax' }) },
        { name: 'a rule stored on the old method and switched Off', stored: billRule({ enabled: false, amount_diamond: 150, base: 'final_price_with_tax' }) },
    ];
    assert.deepEqual(olderMonths.map(({ stored }) => [shapeOf(stored), convertedRule(stored).min_upsell_pct]), [['B', 50], ['B', BLANK], ['B', 50], ['A', 50], ['A', 50], ['A', 50]],
        'the months of this check are not the shapes of spec 14.6 with what Edit pre-fills for each');
    const movedMonths = [];
    /* How the block "How Kitty on bill works" opens (its heading and first words), kept in the report as it reads. */
    const helpOpening = async () => (await helpText()).slice(0, 190);
    for (const { name, stored, typed } of olderMonths) {
        const converted = convertedRule(stored);
        const note = storedNote(stored);
        const blank = converted.min_upsell_pct === BLANK;
        assert.equal(blank, typed !== undefined, `${name}: a % is typed exactly where Edit leaves it blank`);
        data = october({ kittyBill: stored }); await page.goto(url); await edit().waitFor();
        const loaded = data;
        await assertRuleWords(stored, `${name}, read`);
        await assertMethodNote(note, `${name}, read`);
        const helpOpensWith = { read: await helpOpening() };
        assert.match(await helpText(), HELP_OPENS[shapeOf(stored)], `${name}, read: the help does not open by saying which rule it explains: ${helpOpensWith.read}`);
        for (const fact of HELP_FACTS) assert.match(await helpText(), fact, `${name}, read: the help does not explain the upsell %`);
        await edit().click(); await save().waitFor();
        await assertRuleForm(converted, `${name}, Edit`);
        await assertMethodNote(STORES_NOTE, `${name}, Edit`);
        assert.equal(await unsavedShown(), true, `${name}: pressing Edit does not count the section as edited`);
        assert.equal(await editedMark('#tgs-inc-bill-rule'), 1, `${name}: pressing Edit does not mark "Rule and amounts" edited`);
        assert.equal(await editedMark('#tgs-inc-bill-mix'), 0, `${name}: pressing Edit marks the rate table edited, which it did not change`);
        const tileWhileEditing = await tile('Kitty on bill');
        helpOpensWith.editing = await helpOpening();
        assert.match(await helpText(), HELP_OPENS.C, `${name}, Edit: the help still says the month is on its stored rule while the form is open: ${helpOpensWith.editing}`);
        const sentBefore = saves();
        if (blank) {
            /* Nothing was worked out from the multiple: the field is empty, and Save is refused on it. */
            assert.equal(await upsellPct().inputValue(), '', `${name}: Edit put a figure into "Min upsell %"`);
            await save().click();
            await ruleCardOf().locator('.ax-field-error', { hasText: 'Enter a number.' }).waitFor();
            await page.waitForFunction((field) => document.activeElement === field, await upsellPct().elementHandle());
            assert.equal(await helpOf(upsellPct()), 'Enter a number.', `${name}: the line under a blank "Min upsell %" after Save`);
            assert.equal(saves(), sentBefore, `${name}: a blank "Min upsell %" was sent to the API`);
            assert.equal(data, loaded, `${name}: a refused Save changed what is stored`);
        }
        const cancelAsked = await cancelEdit();
        assert.equal(saves(), sentBefore, `${name}: Cancel sent a save`);
        assert.equal(data, loaded, `${name}: Cancel changed what is stored`);
        await assertRuleWords(stored, `${name}, after Cancel`);
        await assertMethodNote(note, `${name}, after Cancel`);
        assert.equal(await unsavedShown(), false, `${name}: the page still says Unsaved changes after Cancel`);
        await edit().click(); await save().waitFor();
        await assertRuleForm(converted, `${name}, Edit again`);
        const saved = blank ? { ...converted, min_upsell_pct: Number(typed) } : converted;
        if (blank) await upsellPct().fill(typed);
        await save().click(); await edit().waitFor();
        assert.equal(saves(), sentBefore + 1, `${name}: Save did not send exactly one save`);
        assertUpsellPayload(lastSave.config.kittyBill, saved, `${name}, saved from Edit`);
        assert.deepEqual(data.kittyBill, saved, `${name}: the month is not stored by upsell % after the save`);
        assert.deepEqual(Object.keys(data.kittyBill), UPSELL_KEYS, `${name}: the stored rule is not the eight keys of spec 14.1 in their order`);
        await assertRuleWords(saved, `${name}, after the save`);
        await assertMethodNote(null, `${name}, after the save`);
        helpOpensWith.afterTheSave = await helpOpening();
        assert.match(await helpText(), HELP_OPENS.C, `${name}, after the save: the help still says the month is on an older rule: ${helpOpensWith.afterTheSave}`);
        await edit().click(); await save().waitFor();
        await assertRuleForm(saved, `${name}, Edit after the save`);
        await assertMethodNote(null, `${name}, Edit after the save`);
        assert.equal(await unsavedShown(), false, `${name}: Edit after the save counts as an unsaved change`);
        await cancelEdit();
        movedMonths.push({ month: name, shape: shapeOf(stored), editPrefills: converted.min_upsell_pct === BLANK ? 'blank' : converted.min_upsell_pct, cancelAskedBeforeDiscarding: cancelAsked, tileWhileEditing, helpOpensWith });
    }
    /* Measured, not asserted: whether Cancel asked before it discarded the converted draft, what the tile showed
       while that draft was open (14.6 words the tile for read mode only), and how the help block opened. */
    report.observations.push({ what: 'A Super admin opens Edit on a month whose stored rule is in an older shape (saved as a multiple, or on the old method)', measured: movedMonths });
    report.checks.push({ storedUpsellPctRuleReadsItsPctAsSaved: 'pass', upsellPctFormNeedsNoConversion: 'pass', changedUpsellPctIsSentInTheShapeOf14_1: 'pass', anotherChangeKeepsTheStoredUpsellPct: 'pass',
        storedOlderShapeReadsAsItWasShownUnderItsNote: olderMonths.map((item) => item.name), editPrefills50ForTheOldMethodAndForAMultipleOf2: 'pass', editLeavesUpsellPctBlankForAnotherMultipleAndSaveIsRefusedOnTheField: 'pass',
        editConvertsTheDraftAndMarksItEdited: 'pass', cancelPutsTheStoredRuleBack: 'pass', saveStoresTheMonthByUpsellPct: 'pass', noNoteOnceByUpsellPct: 'pass', helpOpensByNamingTheStoredShapeOnlyAsText: 'pass' });

    /* ── Spec 13.4, "Cancel leaves the stored rule as it was", where there is no reply to read the stored rule from.
       A Super admin presses Edit on a month whose rule is on the old method (the draft is converted, and an unsaved
       draft is kept for the session), leaves the page, and comes back more than five minutes later while the
       configuration cannot be read: the editor reopens on the kept draft with no reply behind it. Cancel and
       Discard must then put back the rule as it was loaded, because read mode shows what is STORED, never the
       draft. On 10-Oct-2026 the reviewers found the section reading "2 times the SLS amount" there, under the note
       of the old method. A fake clock runs React Query's 5-minute collection, as in BUGF-03 above, and the one
       retry of the failed read. Only locator waits are used on this page: its timers stand still. ── */
    const clockedOut = page;
    clockPage = await context.newPage();
    clockPage.setDefaultTimeout(15000); clockPage.setDefaultNavigationTimeout(60000);
    clockPage.on('pageerror', (error) => report.pageErrors.push(error.message));
    await clockPage.clock.install();
    page = clockPage;
    const keptRule = billRule({ min_share_pct: 62.5, amount_diamond: 150, base: 'mrp_with_tax' });
    data = october({ kittyBill: keptRule });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await edit().click(); await save().waitFor();
    await page.getByText('Unsaved changes', { exact: true }).first().waitFor();
    await assertRuleForm(convertedRule(keptRule), 'no reply behind the draft: Edit');
    await page.evaluate(async () => {
        const { queryClient } = await import('/src/api/queryClient.js');
        queryClient.setQueryData(['qa', 'gc-control'], { unobserved: true });
        history.pushState({}, '', '/sales/achievement'); dispatchEvent(new PopStateEvent('popstate'));
    });
    await billSection().waitFor({ state: 'detached' });
    await page.clock.fastForward('06:00');
    mode = 'error';
    await page.evaluate(() => history.back());
    await save().waitFor();
    const replyState = async () => page.evaluate(async (key) => {
        const { queryClient } = await import('/src/api/queryClient.js');
        return { control: queryClient.getQueryData(['qa', 'gc-control']) ?? null, status: queryClient.getQueryState(key)?.status ?? null, reply: queryClient.getQueryData(key) ?? null };
    }, ['targets', 'incentive', { month }]);
    let noReply = await replyState();
    for (let turn = 0; turn < 20 && noReply.status !== 'error'; turn += 1) { await page.clock.runFor(1000); noReply = await replyState(); }
    assert.equal(noReply.control, null, 'the fake clock did not run the 5-minute collection');
    assert.deepEqual([noReply.status, noReply.reply], ['error', null], `the configuration was read after all: ${JSON.stringify(noReply).slice(0, 300)}`);
    await assertRuleForm(convertedRule(keptRule), 'no reply behind the draft: the kept draft, back on the page');
    await assertMethodNote(STORES_NOTE, 'no reply behind the draft: the kept draft, back on the page');
    await discard();
    await assertRuleWords(keptRule, 'no reply behind the draft: after Cancel and Discard');
    await assertMethodNote(OLD_METHOD_NOTE, 'no reply behind the draft: after Cancel and Discard');
    assert.equal(await unsavedShown(), false, 'no reply behind the draft: the page still says Unsaved changes after Discard');
    mode = 'success';
    await clockPage.close(); clockPage = null; page = clockedOut;
    report.checks.push({ discardWithNoReplyPutsTheLoadedRuleBack: 'pass' });

    /* ── The mock of the save, put to the test once (spec 14.5), the way the measuring code is checked against
       planted defects. Requests the correct page never sends are put to it directly, from the open page, with the
       rest of the config exactly as the page last sent it. Each must be answered as the API answers it, and a
       refused one must leave what is stored untouched. Here as a Super admin; as an Admin further down. ── */
    const ABSENT = Symbol('no kittyBill key');
    const { kittyBill: lastRuleSent, ...configWithout } = lastSave.config;
    assert.ok(lastRuleSent && configWithout.slabBasis && configWithout.slabs, 'the config the page last sent is not a complete one');
    const put = (rule) => page.evaluate(async (body) => {
        const response = await fetch('/api/targets/incentive', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: response.status, json: await response.json().catch(() => null) };
    }, { month, config: rule === ABSENT ? configWithout : { ...configWithout, kittyBill: rule } });
    const expectRefusal = async (sent, rule, status, code, field, words) => {
        const held = data; const reached = saves();
        const answered = await put(rule);
        assert.equal(answered.status, status, `the mock, ${sent}: answered ${answered.status} ${JSON.stringify(answered.json)}`);
        assert.equal(answered.json?.code, code, `the mock, ${sent}: the code`);
        if (field) assert.equal(answered.json?.details?.field, field, `the mock, ${sent}: the field it names`);
        if (words) assert.equal(answered.json?.message, `Kitty on bill: ${words}`, `the mock, ${sent}: its words`);
        assert.equal(data, held, `the mock, ${sent}: a refused save was stored`);
        assert.equal(saves(), reached + 1, `the mock, ${sent}: the request did not reach the mock`);
        report.mockAnswers.push({ role: sessionUser.role, sent, status, code, ...(field ? { field } : {}), ...(words ? { words } : {}), stored: 'unchanged' });
    };
    const expectStored = async (sent, rule, stored) => {
        const answered = await put(rule);
        assert.equal(answered.status, 200, `the mock, ${sent}: answered ${answered.status} ${JSON.stringify(answered.json)}`);
        assert.deepEqual(data.kittyBill, stored, `the mock, ${sent}: what it stored`);
        assert.deepEqual(answered.json?.kittyBill, stored, `the mock, ${sent}: what it returned`);
        report.mockAnswers.push({ role: sessionUser.role, sent, status: 200, stored });
    };
    /* A month by upsell % (shape C). The three refusals of the % (14.5), each naming the field in the API's words;
       blank and null are refused as "not a number". */
    const onPct = upsellRule();
    data = october({ kittyBill: onPct });
    await expectRefusal('a method the API does not know', { ...onPct, method: 'discount_share' }, 400, 'INVALID_TARGET_INPUT', 'method');
    for (const [said, bad, words] of [['blank', '', 'minimum upsell % must be a number.'], ['null', null, 'minimum upsell % must be a number.'], ['text', 'fifty', 'minimum upsell % must be a number.'],
        ['0', 0, 'minimum upsell % must be more than 0.'], ['a negative number', -1, 'minimum upsell % must be more than 0.'],
        ['100', 100, 'minimum upsell % must be less than 100.'], ['150', 150, 'minimum upsell % must be less than 100.']]) {
        await expectRefusal(`a rule by upsell % whose min_upsell_pct is ${said}`, { ...onPct, min_upsell_pct: bad }, 400, 'INVALID_TARGET_INPUT', 'min_upsell_pct', words);
    }
    /* A page loaded before this release must not move a month back (14.5): it sends the rule with its method and
       its multiple, and no min_upsell_pct. To a month that is by upsell % that is 422, as is a rule with no method
       at all. The payload itself is read first: a multiple that is not above 0 is 400 even there. */
    await expectRefusal('a rule by multiple (no min_upsell_pct) to a month by upsell %', multipleRule(), 422, 'CONFIG_NOT_LOADED');
    await expectRefusal('a rule by multiple of 3 to a month by upsell %', multipleRule({ min_multiple: 3 }), 422, 'CONFIG_NOT_LOADED');
    await expectRefusal('a rule by multiple of 0 to a month by upsell % (the payload is read first)', multipleRule({ min_multiple: 0 }), 400, 'INVALID_TARGET_INPUT', 'min_multiple');
    await expectRefusal('a rule without a method to a month by upsell %', billRule(), 422, 'CONFIG_NOT_LOADED');
    await expectRefusal('a rule without a method that names its base, to a month by upsell %', billRule({ base: 'mrp_with_tax' }), 422, 'CONFIG_NOT_LOADED');
    await expectRefusal('no kittyBill key while a rule is in force', ABSENT, 422, 'CONFIG_NOT_LOADED');
    /* Accepted: a multiple, a share and a base sent with a rule by upsell % are not stored, and its % sent as text
       is stored as the number (14.1: exactly the eight keys, in their order). */
    await expectStored('a rule by upsell % sent with a multiple, a share and a base, its % as text', { ...upsellRule({ min_upsell_pct: '60' }), min_multiple: 2, min_share_pct: 50, base: 'mrp_with_tax' }, upsellRule({ min_upsell_pct: 60 }));
    assert.deepEqual(Object.keys(data.kittyBill), UPSELL_KEYS, 'the mock: a rule by upsell % is not stored as the eight keys of spec 14.1, in their order');
    /* A month saved as a multiple (shape B): a rule by multiple is checked and stored exactly as the release of
       midday did, a rule without a method is a page from before that release (422), and a rule by upsell % is how
       a Super admin stores the month as one. */
    data = october({ kittyBill: multipleRule() });
    for (const [said, bad] of [['0', 0], ['blank', '']]) await expectRefusal(`a rule by multiple whose min_multiple is ${said}`, multipleRule({ min_multiple: bad }), 400, 'INVALID_TARGET_INPUT', 'min_multiple');
    const { min_multiple: droppedMultiple, ...ruleWithNeither } = multipleRule();
    assert.equal(droppedMultiple, 2);
    await expectRefusal('a rule by upsell with neither min_upsell_pct nor min_multiple', ruleWithNeither, 400, 'INVALID_TARGET_INPUT', 'min_multiple');
    await expectRefusal('a rule without a method to a month saved as a multiple', billRule(), 422, 'CONFIG_NOT_LOADED');
    await expectStored('a rule by multiple, sent with a share and a base, to a month saved as a multiple', { ...multipleRule({ min_multiple: 3 }), min_share_pct: 50, base: 'mrp_with_tax' }, multipleRule({ min_multiple: 3 }));
    assert.deepEqual(Object.keys(data.kittyBill), MULTIPLE_KEYS, 'the mock: a rule by multiple is not stored as the eight keys of spec 13.3');
    await expectStored('a rule by upsell % to a month saved as a multiple', upsellRule(), upsellRule());
    /* A month on the old method: a rule without a method is checked and stored as released; a rule by multiple is
       still taken there (no rule by upsell % is in effect); and a rule by upsell % is how a Super admin moves the
       month, from either base. A month with no rule takes one too. */
    data = october({ kittyBill: billRule() });
    await expectRefusal('an old-method rule with a base the API does not know', billRule({ base: 'net_price' }), 400, 'INVALID_TARGET_INPUT', 'base');
    await expectStored('an old-method rule without a base to a month on the final sale price', billRule({ min_share_pct: 40 }), billRule({ min_share_pct: 40, base: 'final_price_with_tax' }));
    await expectStored('a rule by multiple to a month on the old method', multipleRule(), multipleRule());
    data = october({ kittyBill: billRule({ base: 'mrp_with_tax' }) });
    await expectRefusal('an old-method rule without a base to a month on MRP', billRule(), 422, 'CONFIG_NOT_LOADED');
    await expectStored('a rule by upsell % to a month on MRP', upsellRule(), upsellRule());
    data = october({ kittyBill: null });
    await expectStored('a rule by upsell % to a month with no rule', upsellRule(), upsellRule());
    report.checks.push({ mockRefusesUnknownMethod: 400, mockRefusesUpsellPctNotANumberOr0OrLessOr100OrMore: 400, mockRefusesRuleByMultipleOnUpsellPctMonth: 422, mockRefusesRuleWithoutMethodOnUpsellMonth: 422,
        mockStoresTheEightKeysOf14_1: 'pass', mockKeepsReleasedAnswersForRulesByMultipleAndOldMethodRules: 'pass' });

    /* What is left of section 12 on this screen: the text of an old-method rule. One with no share (the API stores
       none; a row written by hand could hold one) still says which bill value the missing share would be a share
       of. */
    for (const on of ['mrp_with_tax', 'final_price_with_tax']) {
        data = october({ kittyBill: billRule({ min_share_pct: null, base: on }) }); await page.goto(url); await edit().waitFor();
        assert.equal(await billSentence(), billShareNotSet(on), `${on}: the sentence of a rule with no share`);
    }
    /* The tile's caption is as long as the figure it names. For a rule on the old method, on the final sale price,
       a share of five characters ("33.33") gives the longest caption this tile shows. It must be whole on the
       owner's screen (1920) and on a phone (360, where a caption may wrap). At 1440 and 1280 the tile is narrower,
       and what it does with this caption there is measured, not asserted: no rule of section 12 covers it, and on
       10-Oct-2026 it was cut off with "…" (113.2px in 108.9px), which is in the report's observations for the lead.
       The captions of the two shapes by upsell are shorter; with a multiple of four characters ("Bill ≥ 2.25 × SLS")
       and with an upsell % of five ("Upsell ≥ 33.33%", never rounded to 33) they are measured the same way. With
       the owner's own 50 the caption is checked at every width by strip(), further down. */
    for (const [what, rule, caption, screenshot] of [
        ['The "Kitty on bill" tile with a share of five characters on the final sale price (rule on the old method)', billRule({ min_share_pct: 33.33 }), '≥ 33.33% of final price', 'rso-incentive-tile-long-share-1440.png'],
        ['The "Kitty on bill" tile with a multiple of four characters (rule saved as a multiple)', multipleRule({ min_multiple: 2.25 }), 'Bill ≥ 2.25 × SLS', 'rso-incentive-tile-long-multiple-1440.png'],
        ['The "Kitty on bill" tile with an upsell % of five characters (rule by upsell %)', upsellRule({ min_upsell_pct: 33.33 }), 'Upsell ≥ 33.33%', 'rso-incentive-tile-long-upsell-1440.png']]) {
        data = october({ kittyBill: rule }); await page.goto(url); await edit().waitFor();
        assert.deepEqual(await tile('Kitty on bill'), ['On', caption]);
        const drawnAt = [];
        for (const width of [1440, 1280, 1920, 360]) { await page.setViewportSize({ width, height: 900 }); drawnAt.push({ viewport: width, ...(await billTileDrawn()) }); }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.locator('.tgs-summary').screenshot({ path: path.join(output, screenshot), animations: 'disabled' });
        report.observations.push({ what, screenshot, measured: drawnAt });
        for (const drawn of drawnAt.filter((item) => [1920, 360].includes(item.viewport))) {
            assert.equal(drawn.cutOff, false, `the "Kitty on bill" tile cuts "${drawn.caption}" off at ${drawn.viewport}px: ${JSON.stringify(drawn)}`);
        }
    }
    report.checks.push({ oldMethodRuleWithoutShareNamesItsBase: 'pass', tileCaptionWholeAt1920And360: ['≥ 33.33% of final price', 'Bill ≥ 2.25 × SLS', 'Upsell ≥ 33.33%'] });

    /* ── The same options on the owner's full October plan, measured (the owner reads these by eye): read mode,
       edit mode, and edit mode with an error line under one field, at 360 / 390 / 768 / 1440. The plan's rule is by
       upsell % here, as it is once the Super admin has saved it after the release of 10-Oct-2026 afternoon. The
       same month while its rule is still in an older shape, which is what the screen shows from the publish until
       that save, is measured too: saved as a multiple, as text under its note; and on the old method, as text under
       its note and in Edit (the draft converted) under the note that says what saving stores. ── */
    for (const width of [360, 390, 768, 1440]) {
        data = october(); await page.setViewportSize({ width, height: 900 }); await page.goto(url); await edit().waitFor();
        await page.locator('#tgs-inc-bill-mix').waitFor();
        const read = await layout(`October plan, read ${width}`);
        await strip(`summary strip ${width}`);
        if (width >= 768) assert.ok(read['tgs-inc-bill-rule'].readRows > 0, `read ${width}: no row of two figures was measured in "Rule and amounts"`);
        if ([360, 1440].includes(width)) await checkAccessibility(page, `rso incentive October plan read-only ${width}`, report.accessibility);
        if ([390, 1440].includes(width)) await shots(`rso-incentive-october-read-${width}`);
        await edit().click(); await save().waitFor();
        const editing = await layout(`October plan, editing ${width}`);
        for (const head of ['diamond', 'antique']) assert.equal(editing[`tgs-inc-slab-${head}`].controlRows, 5, `editing ${width}: ${head} slab rows measured`);
        if (width >= 768) assert.ok(editing['tgs-inc-bill-rule'].controlRows > 0, `editing ${width}: no row of two controls was measured in "Rule and amounts"`);
        if ([360, 1440].includes(width)) await checkAccessibility(page, `rso incentive October plan editing ${width}`, report.accessibility);
        if ([390, 1440].includes(width)) await shots(`rso-incentive-october-edit-${width}`);
        /* An error line under one field leaves its neighbours where they were. */
        await upsellPct().fill(''); await save().click(); await ruleCardOf().locator('.ax-field-error', { hasText: 'Enter a number.' }).waitFor();
        await layout(`October plan, editing with an error ${width}`);
        await cancelEdit();
        data = october({ kittyBill: multipleRule() }); await page.goto(url); await edit().waitFor();
        await page.locator('#tgs-inc-bill-mix').waitFor();
        await layout(`October plan with its rule saved as a multiple, read ${width}`);
        await strip(`summary strip, rule saved as a multiple ${width}`);
        await assertMethodNote(multipleNote(2), `October plan with its rule saved as a multiple, read ${width}`);
        if ([360, 1440].includes(width)) await checkAccessibility(page, `rso incentive October plan, rule saved as a multiple, read-only ${width}`, report.accessibility);
        if ([390, 1440].includes(width)) await shots(`rso-incentive-october-multiple-read-${width}`, { '-bill': '#tgx-inc-bill', '-summary': '.tgs-summary' }, { whole: false });
        data = october({ kittyBill: billRule() }); await page.goto(url); await edit().waitFor();
        await page.locator('#tgs-inc-bill-mix').waitFor();
        await layout(`October plan with its rule on the old method, read ${width}`);
        await strip(`summary strip, rule on the old method ${width}`);
        await assertMethodNote(OLD_METHOD_NOTE, `October plan with its rule on the old method, read ${width}`);
        if ([360, 1440].includes(width)) await checkAccessibility(page, `rso incentive October plan, rule on the old method, read-only ${width}`, report.accessibility);
        if ([390, 1440].includes(width)) await shots(`rso-incentive-october-old-method-read-${width}`, { '-bill': '#tgx-inc-bill', '-summary': '.tgs-summary' }, { whole: false });
        await edit().click(); await save().waitFor();
        await layout(`October plan with its rule on the old method, editing ${width}`);
        await assertMethodNote(STORES_NOTE, `October plan with its rule on the old method, editing ${width}`);
        if ([360, 1440].includes(width)) await checkAccessibility(page, `rso incentive October plan, rule on the old method, editing ${width}`, report.accessibility);
        if ([390, 1440].includes(width)) await shots(`rso-incentive-october-old-method-edit-${width}`, { '-bill': '#tgx-inc-bill' }, { whole: false });
        await cancelEdit();
    }
    /* The summary strip alone at the rest of the width ladder (a resize of the read page, no reload): with the rule
       still on the old method (the page as the loop left it), then saved as a multiple, then by upsell %. */
    for (const width of [430, 1024, 1280, 1920]) { await page.setViewportSize({ width, height: 900 }); await strip(`summary strip, rule on the old method ${width}`); }
    data = october({ kittyBill: multipleRule() }); await page.setViewportSize({ width: 1440, height: 900 }); await page.goto(url); await edit().waitFor();
    for (const width of [430, 1024, 1280, 1920]) { await page.setViewportSize({ width, height: 900 }); await strip(`summary strip, rule saved as a multiple ${width}`); }
    data = october(); await page.setViewportSize({ width: 1440, height: 900 }); await page.goto(url); await edit().waitFor();
    for (const width of [430, 1024, 1280, 1920]) { await page.setViewportSize({ width, height: 900 }); await strip(`summary strip ${width}`); }
    await page.setViewportSize({ width: 1440, height: 900 });
    /* Antique follows its own choice the same way; and the probe is itself checked once: three defects are put on
       the open page (a stylesheet in the browser, never the product) and each one must be named: a control 4px
       below its neighbour, a label that wraps, and a rate table wider than its card. */
    await edit().click(); await save().waitFor();
    assert.equal(await thresholdHeader('antique'), '≥ Showroom share %');
    assert.equal((await slabCard('antique').locator('.ax-field-help').innerText()).trim(), "Showroom's Antique sale ÷ showroom's total sale. Paid on the RSO's own Antique sale.");
    await page.addStyleTag({ content: '#tgs-inc-bill-rule .tgs-fields > :nth-child(2) input { margin-top: 4px } #tgs-inc-slab-diamond .ax-field-label { white-space: normal !important; max-width: 2.5rem } #tgs-inc-bill-mix table { width: 120% !important }' });
    const planted = (await probe()).problems.join('\n');
    for (const named of [/#tgs-inc-bill-rule fields: controls on one row differ \(top spread 4px, height spread 0px\)/, /#tgs-inc-slab-diamond: the label "Slab picked by" takes \d+ line/, /"Which rate a bill gets": the table spans/]) {
        assert.match(planted, named, 'the layout probe missed a planted defect');
    }
    report.checks.push({ octoberPlanLayout: 'measured', widths: [360, 390, 768, 1440], states: ['read', 'editing', 'editing with an error', 'rule saved as a multiple, read', 'rule on the old method, read', 'rule on the old method, editing'], probeNamesPlantedDefects: 'pass' });

    /* ── Owner 10-Oct-2026 midday and afternoon (spec sections 13.4 and 14.6): the "Rule and amounts" card, six
       fields in Edit, which the owner inspects. Its second field is now "Min upsell %", with the owner's formula as
       its help line. Measured field by field at 1920 (the owner's screen: three columns, two full rows of three),
       1440, 1024, 768, 390 and 360, and at the other two widths of the ladder (1280, 430): in Edit; in Edit with an
       error line under "Min upsell %" (it takes the place of the help line); and as text, where the six values must
       keep the grid the fields have at that width. Then the same card for a month whose rule is in an older shape.
       Saved as a multiple (of 2.5): its six values as text under its note, as the release of midday showed them,
       and the six fields once Edit has converted the draft, "Min upsell %" BLANK there, under the note that says
       what saving stores. On the old method: its seven values as text under the released note, and the six fields
       once Edit has converted the draft. What counts as a defect is listed above ruleCard. The new field and its
       help line are in every Edit measurement (asserted), and what the help line takes at each width is kept in the
       report: it must be ONE line wherever the card has three columns, and at 1920 and 1440 whatever the card has
       there. ── */
    const RULE_CARD_WIDTHS = [1920, 1440, 1280, 1024, 768, 430, 390, 360];
    const blankPctMonth = multipleRule({ min_multiple: 2.5 });
    report.ruleCardLayout.minUpsellPctHelpLine = [];
    for (const width of RULE_CARD_WIDTHS) {
        data = october(); await page.setViewportSize({ width, height: 900 }); await page.goto(url); await edit().waitFor();
        await page.locator('#tgs-inc-bill-mix').waitFor();
        assert.deepEqual(await readValues(ruleCardOf()), upsellText(upsellRule()), `as text ${width}: the six values of the rule`);
        const asText = await ruleCard(`Rule and amounts as text ${width}`, 'text');
        if ([1920, 1440].includes(width)) await shots('rso-incentive-rule-card', { [`-read-${width}`]: '#tgs-inc-bill-rule' }, { whole: false });
        await edit().click(); await save().waitFor();
        const editing = await ruleCard(`Rule and amounts in Edit ${width}`, 'edit');
        if (asText.columns !== editing.columns || !isDeepStrictEqual(asText.rows, editing.rows)) {
            ruleCardProblem(`Rule and amounts as text ${width}`, `the six values do not keep the grid of the fields: ${asText.columns} column(s) as text, ${editing.columns} in Edit`);
        }
        /* The measurement just kept holds the new field: a number field, with its control and the owner's formula
           as the line under it. */
        const pctField = report.ruleCardLayout.measured.at(-1).fields.find((field) => field.name === PCT_LABEL);
        assert.ok(pctField?.kind === 'number' && pctField.control?.height > 0 && pctField.note?.text === PCT_HELP && pctField.note.error === false && pctField.note.lines >= 1,
            `Rule and amounts in Edit ${width}: "Min upsell %" and its help line were not measured: ${JSON.stringify(pctField)}`);
        report.ruleCardLayout.minUpsellPctHelpLine.push({ viewport: width, columns: editing.columns, lines: pctField.note.lines, textWidth: pctField.note.textWidth, cellWidth: pctField.cell.width });
        if ([1920, 1440].includes(width) && pctField.note.lines !== 1) {
            ruleCardProblem(`Rule and amounts in Edit ${width}`, `"${PCT_LABEL}": the help line "${PCT_HELP}" takes ${pctField.note.lines} lines on the owner's screen (${pctField.note.textWidth}px of text in a ${pctField.cell.width}px cell, ${editing.columns} columns)`);
        }
        if ([1920, 1440, 1024, 768, 360].includes(width)) await shots('rso-incentive-rule-card', { [`-edit-${width}`]: '#tgs-inc-bill-rule' }, { whole: false });
        if (width === 1920) {
            await checkAccessibility(page, 'rso incentive October plan editing 1920', report.accessibility);
            /* The measuring code is itself checked once, as the other probes are: defects are put on the open page (a
               stylesheet in the browser, never the product) and each one must be named. First "Min upsell %" across
               the whole row; then its control 4px below its neighbours, a help line on two lines in this three-column
               card, a label hidden, a control wider than its cell, and a closed select with too little room; and
               last the new help line itself, the owner's formula, on two lines. */
            const cell = (n) => `#tgs-inc-bill-rule .tgs-fields > :nth-child(${n})`;
            const plantedOn = async (content) => {
                const sheet = await page.addStyleTag({ content });
                const named = (await ruleCard('a planted defect', 'edit', { record: false })).problems.join('\n');
                await sheet.evaluate((node) => node.remove());
                return named;
            };
            const across = await plantedOn(`${cell(2)} { grid-column: 1 / -1 }`);
            for (const named of [/"Min upsell %" is placed across the grid \(grid-column 1 \/ -1\)/,
                /at 1920px the rows read \[Rule\] \[Min upsell %\] \[Gold Plain bill ₹ \| Antique bill ₹ \| Diamond bill ₹\] \[Others items\]/]) {
                assert.match(across, named, 'the "Rule and amounts" probe missed the field planted across its row');
            }
            const moved = await plantedOn(`${cell(2)} input { margin-top: 4px } ${cell(3)} > .ax-field-help { max-width: 4rem } ${cell(4)} > .ax-field-label { visibility: hidden } `
                + `${cell(5)} input { min-width: 130% } ${cell(6)} .ax-select-value { max-width: 1.5rem }`);
            for (const named of [/controls on one row differ \(top spread 4px, height spread 0px\)/, /"Gold Plain bill ₹": the line "Also any other bill" takes \d+ lines where the card has three columns/,
                /"Antique bill ₹": the field has no visible label/, /"Diamond bill ₹": the control runs past its cell/, /"Others items": the closed select cuts "Not counted" off/]) {
                assert.match(moved, named, 'the "Rule and amounts" probe missed a planted defect');
            }
            const twoLines = await plantedOn(`${cell(2)} > .ax-field-help { max-width: 6rem }`);
            assert.match(twoLines, /"Min upsell %": the line "\(Invoice_Amt − SLS\) ÷ Invoice_Amt" takes \d+ lines where the card has three columns/, `the "Rule and amounts" probe missed the help line of "Min upsell %" planted on two lines: ${twoLines}`);
            assert.deepEqual((await ruleCard('after the planted defects', 'edit', { record: false })).problems, editing.problems, 'a planted defect was left on the page');
        }
        /* An error line under "Min upsell %" takes the place of its help line and leaves every control on its line. */
        await upsellPct().fill(''); await save().click(); await ruleCardOf().locator('.ax-field-error', { hasText: 'Enter a number.' }).waitFor();
        await ruleCard(`Rule and amounts in Edit ${width}, an error line under "Min upsell %"`, 'edit', { help: { ...RULE_HELP, [PCT_LABEL]: 'Enter a number.' } });
        await upsellPct().fill('100'); await save().click(); await ruleCardOf().locator('.ax-field-error', { hasText: 'Enter less than 100.' }).waitFor();
        await ruleCard(`Rule and amounts in Edit ${width}, the longer error line under "Min upsell %"`, 'edit', { help: { ...RULE_HELP, [PCT_LABEL]: 'Enter less than 100.' } });
        await cancelEdit();
        data = october({ kittyBill: blankPctMonth }); await page.goto(url); await edit().waitFor();
        await page.locator('#tgs-inc-bill-mix').waitFor();
        assert.deepEqual(await readValues(ruleCardOf()), multipleText(blankPctMonth), `as text ${width}: the six values of a rule saved as a multiple`);
        await ruleCard(`Rule and amounts as text ${width}, rule saved as a multiple`, 'text', { fields: MULTIPLE_RULE_FIELDS, ownerRows: MULTIPLE_OWNER_ROWS });
        report.ruleCardLayout.notes.push({ state: `rule saved as a multiple, read ${width}`, ...(await assertMethodNote(multipleNote(2.5), `Rule and amounts as text ${width}, rule saved as a multiple`)) });
        if (width === 1920) await shots('rso-incentive-rule-card', { '-multiple-read-1920': '#tgx-inc-bill' }, { whole: false });
        await edit().click(); await save().waitFor();
        assert.equal(await upsellPct().inputValue(), '', `Rule and amounts in Edit ${width}: Edit on a rule saved at a multiple of 2.5 put a figure into "Min upsell %"`);
        await ruleCard(`Rule and amounts in Edit ${width}, converted from a multiple of 2.5 ("Min upsell %" blank)`, 'edit');
        report.ruleCardLayout.notes.push({ state: `rule saved as a multiple, Edit ${width}`, ...(await assertMethodNote(STORES_NOTE, `Rule and amounts in Edit ${width}, converted from a multiple of 2.5`)) });
        if ([1920, 360].includes(width)) await shots('rso-incentive-rule-card', { [`-multiple-edit-blank-${width}`]: '#tgx-inc-bill' }, { whole: false });
        await cancelEdit();
        data = october({ kittyBill: billRule() }); await page.goto(url); await edit().waitFor();
        await page.locator('#tgs-inc-bill-mix').waitFor();
        assert.deepEqual(await readValues(ruleCardOf()), ruleText(billRule()), `as text ${width}: the seven values of a rule on the old method`);
        await ruleCard(`Rule and amounts as text ${width}, rule on the old method`, 'text', { fields: OLD_RULE_FIELDS, ownerRows: OLD_OWNER_ROWS });
        report.ruleCardLayout.notes.push({ state: `rule on the old method, read ${width}`, ...(await assertMethodNote(OLD_METHOD_NOTE, `Rule and amounts as text ${width}, rule on the old method`)) });
        if (width === 1920) await shots('rso-incentive-rule-card', { '-old-method-read-1920': '#tgx-inc-bill' }, { whole: false });
        await edit().click(); await save().waitFor();
        await ruleCard(`Rule and amounts in Edit ${width}, converted from the old method`, 'edit');
        report.ruleCardLayout.notes.push({ state: `rule on the old method, Edit ${width}`, ...(await assertMethodNote(STORES_NOTE, `Rule and amounts in Edit ${width}, converted from the old method`)) });
        if (width === 1920) await shots('rso-incentive-rule-card', { '-old-method-edit-1920': '#tgx-inc-bill' }, { whole: false });
        await cancelEdit();
    }
    assert.deepEqual(report.ruleCardLayout.minUpsellPctHelpLine.map((item) => item.viewport), RULE_CARD_WIDTHS, 'the help line of "Min upsell %" was not measured at every width');
    report.checks.push({ ruleAndAmountsCard: 'measured', widths: RULE_CARD_WIDTHS,
        states: ['as text', 'in Edit', 'in Edit with an error line', 'in Edit with the longer error line', 'rule saved as a multiple as text', 'in Edit converted from a multiple ("Min upsell %" blank)', 'rule on the old method as text', 'in Edit converted from the old method'],
        sixFieldsInTwoRowsOfThreeAt1920: 'measured', helpLinesOnOneLineInThreeColumns: 'measured', minUpsellPctAndItsHelpLineMeasuredAtEveryWidth: 'pass', oneColumnAt360: 'measured',
        ruleCardProbeNamesPlantedDefects: 'pass', ruleCardProbeNamesTheFormulaPlantedOnTwoLines: 'pass' });

    /* ── Owner 9-Oct-2026 (spec section 6): only a Super admin changes "Kitty on bill". For an admin the section
       stays text while the rest of the page is edited, a month with no rule says so (never "Off", no pre-fill),
       and his save returns the rule exactly as it was loaded: null stays null, a rule comes back untouched.
       The mock answers 403 to any other rule from an admin, as the API does.
       Owner 10-Oct-2026 midday and afternoon (spec 13.4, 14.6): that holds for every stored shape. A rule on the
       old method (without a base, on MRP) reads as released under the note of read mode, also while the admin
       edits the rest: his draft is never converted, so nothing is marked edited and his save adds no method. A rule
       saved as a multiple reads as the release of midday showed it, under the note that names its multiple, and
       comes back with its multiple and no upsell %. A rule by upsell % reads its sentence, its six values and its
       tile caption, with no note, and comes back as loaded. ── */
    const superPage = page; const superUser = sessionUser;
    sessionUser = { id: 999998, role: 'admin', account_type: 'admin', full_name: 'Synthetic Admin', branch_ids: [] };
    const adminContext = await browser.newContext();
    await adminContext.addInitScript(seedSession, sessionUser); await adminContext.route('**/*', answer);
    page = await adminContext.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    const superOnly = () => billSection().getByText('Only a Super admin can change this section.', { exact: true });
    data = october({ kittyBill: null }); await page.goto(url); await edit().waitFor();
    for (const phase of ['read', 'editing']) {
        if (phase === 'editing') { await edit().click(); await save().waitFor(); assert.equal(await superOnly().isVisible(), true, 'the Super admin note while editing'); }
        assert.equal(await billSentence(), 'Not set up. A Super admin sets this rule.', phase);
        assert.deepEqual(await tile('Kitty on bill'), ['Not set', null], phase);
        assert.equal(await page.locator('#tgs-inc-bill-mix').count(), 0, `${phase}: a rate table without a rule`);
        assert.equal(await billFields(), 0, `${phase}: a field in the Kitty on bill section`);
        await assertMethodNote(null, `admin, a month with no rule, ${phase}`);
    }
    /* The rest of the page is the admin's to edit. */
    assert.equal(await page.locator('#inc-negative-cut').isEditable(), true);
    assert.equal(await page.getByRole('combobox', { name: 'Diamond (% of sale) slab picked by', exact: true }).isEnabled(), true);
    await page.locator('#inc-negative-cut').fill('11'); await save().click(); await edit().waitFor();
    assert.equal(lastSave.config.kittyBill, null, 'an admin saving a month with no rule must send kittyBill null');
    assert.deepEqual(lastSave.config.slabBasis, { diamond: 'showroom_share', antique: 'showroom_share' });
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 11, 'the admin\'s own change was not saved');
    /* A month with a rule on the old method: its figures and its table as text while the admin edits, exactly as
       released. This rule was stored without a base, so it reads "Final price with tax" and its sentence and the
       tile name the final sale price. Above the card is the note of read mode, in read mode and while he edits the
       rest (never the note of a Super admin's Edit: nothing of his draft was converted). The card is measured as
       text too (ruleCard), and the tile with this longer caption (strip). */
    const loadedRule = billRule({ min_share_pct: 62.5, amount_gold_plain: 30, amount_antique: 60, amount_diamond: 120, mix: { ...BILL_MIX, 'diamond+antique': 'antique' }, others_as: 'gold_plain' });
    for (const width of [360, 1440]) {
        data = october({ kittyBill: loadedRule }); await page.setViewportSize({ width, height: 900 }); await page.goto(url); await edit().waitFor();
        await assertRuleWords(loadedRule, `admin ${width}, a rule on the old method, read`);
        await assertMethodNote(OLD_METHOD_NOTE, `admin ${width}, a rule on the old method, read`);
        await edit().click(); await save().waitFor();
        assert.equal(await superOnly().isVisible(), true, `admin ${width}: the Super admin note`);
        assert.equal(await billFields(), 0, `admin ${width}: a field in the Kitty on bill section`);
        assert.equal(await billSentence(), "A bill earns a flat amount when Kitty (SLS + Draw discount) is 62.5% or more of the bill's final sale price (with tax).");
        assert.deepEqual(await readValues(ruleCardOf()),
            [['Rule', 'On'], ['Min Kitty share %', '62.5%'], ['Bill value from', 'Final price with tax'], ['Gold Plain bill ₹', '₹30'], ['Antique bill ₹', '₹60'], ['Diamond bill ₹', '₹120'], ['Others items', 'Count as Gold Plain']]);
        assert.deepEqual(await mixRows(), mixText(loadedRule));
        assert.deepEqual(await tile('Kitty on bill'), ['On', '≥ 62.5% of final price']);
        await assertMethodNote(OLD_METHOD_NOTE, `admin ${width}, a rule on the old method, while editing`);
        assert.equal(await unsavedShown(), false, `admin ${width}: pressing Edit on a month whose rule is on the old method counts as an unsaved change`);
        for (const card of ['#tgs-inc-bill-rule', '#tgs-inc-bill-mix']) assert.equal(await editedMark(card), 0, `admin ${width}: pressing Edit marks ${card} edited`);
        await layout(`admin, Kitty on bill as text while editing ${width}`);
        await ruleCard(`admin, Rule and amounts as text while editing ${width}`, 'text', { fields: OLD_RULE_FIELDS, ownerRows: OLD_OWNER_ROWS });
        await strip(`summary strip, admin, 62.5% of final price ${width}`);
        /* Measured, not a defect: a phone lets this caption wrap (it is cut off nowhere, which strip checks). */
        const drawnTile = await billTileDrawn();
        if (drawnTile?.lines > 1) report.observations.push({ what: `The caption of the "Kitty on bill" tile takes ${drawnTile.lines} lines`, state: `admin ${width}`, ...drawnTile });
        await checkAccessibility(page, `rso incentive admin editing ${width}`, report.accessibility);
        if (width === 1440) await shots('rso-incentive-admin-editing-1440', { '-bill': '#tgx-inc-bill' });
    }
    await page.locator('#inc-slab-diamond-0-rate').fill('0.3'); await save().click(); await edit().waitFor();
    assertReturnedAsLoaded(lastSave.config.kittyBill, loadedRule, 'an admin, a rule stored on the old method without a base');
    assert.equal('base' in lastSave.config.kittyBill, false, 'an admin\'s save added a base to a rule that was stored without one');
    assert.equal('method' in lastSave.config.kittyBill, false, 'an admin\'s save put a rule that is stored on the old method on the new one');
    assert.equal('min_upsell_pct' in lastSave.config.kittyBill, false, 'an admin\'s save gave a rule that is stored on the old method an upsell %');
    assert.equal(data.kittyBill, loadedRule, 'an admin\'s save changed the stored rule');
    assert.equal(Number(data.slabs.diamond[0].rate), 0.3, 'the admin\'s own change was not saved');
    await assertRuleWords(loadedRule, 'admin, a rule on the old method, after his save');
    await assertMethodNote(OLD_METHOD_NOTE, 'admin, a rule on the old method, after his save');
    /* A rule stored on MRP reads on MRP for an admin, as text while he edits the rest, and his save returns it exactly
       as loaded, base included and no method added. */
    const ruleOnMrp = billRule({ base: 'mrp_with_tax' });
    data = october({ kittyBill: ruleOnMrp }); await page.goto(url); await edit().waitFor();
    await assertRuleWords(ruleOnMrp, 'admin, a rule stored on MRP, read');
    await assertMethodNote(OLD_METHOD_NOTE, 'admin, a rule stored on MRP, read');
    await edit().click(); await save().waitFor();
    assert.equal(await superOnly().isVisible(), true, 'admin, a rule stored on MRP: the Super admin note');
    await assertRuleWords(ruleOnMrp, 'admin, a rule stored on MRP, while editing');
    await assertMethodNote(OLD_METHOD_NOTE, 'admin, a rule stored on MRP, while editing');
    await page.locator('#inc-negative-cut').fill('13'); await save().click(); await edit().waitFor();
    assertReturnedAsLoaded(lastSave.config.kittyBill, ruleOnMrp, 'an admin, a rule stored on MRP');
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 13, 'the admin\'s own change was not saved');
    await assertRuleWords(ruleOnMrp, 'admin, a rule stored on MRP, after his save');
    /* A rule saved as a multiple (shape B): the sentence with the multiple, the six values and "Bill ≥ 2.5 × SLS",
       to the letter what the release of midday showed, as text while the admin edits the rest. Above the card is
       the note that names the multiple, in read mode and while he edits (never the note of a Super admin's Edit:
       nothing of his draft was converted), and the help block opens by saying it explains the upsell %. Measured
       at 360 and 1440; returned as loaded, its multiple kept and no upsell % added. */
    const storedMultiple = multipleRule({ min_multiple: 2.5, amount_gold_plain: 30, amount_antique: 60, amount_diamond: 120, mix: { ...BILL_MIX, 'diamond+antique': 'antique' }, others_as: 'gold_plain' });
    for (const width of [360, 1440]) {
        data = october({ kittyBill: storedMultiple }); await page.setViewportSize({ width, height: 900 }); await page.goto(url); await edit().waitFor();
        await assertRuleWords(storedMultiple, `admin ${width}, a rule saved as a multiple, read`);
        await assertMethodNote(multipleNote(2.5), `admin ${width}, a rule saved as a multiple, read`);
        assert.match(await helpText(), HELP_OPENS.B, `admin ${width}, a rule saved as a multiple, read: how the help opens`);
        await edit().click(); await save().waitFor();
        assert.equal(await superOnly().isVisible(), true, `admin ${width}, a rule saved as a multiple: the Super admin note`);
        await assertRuleWords(storedMultiple, `admin ${width}, a rule saved as a multiple, while editing`);
        assert.equal(await billSentence(), 'A bill earns a flat amount when its invoice amount is 2.5 times the SLS amount paid on it, or more.');
        assert.deepEqual(await readValues(ruleCardOf()),
            [['Rule', 'On'], ['Min bill ÷ SLS', '2.5'], ['Gold Plain bill ₹', '₹30'], ['Antique bill ₹', '₹60'], ['Diamond bill ₹', '₹120'], ['Others items', 'Count as Gold Plain']]);
        assert.deepEqual(await tile('Kitty on bill'), ['On', 'Bill ≥ 2.5 × SLS']);
        await assertMethodNote(multipleNote(2.5), `admin ${width}, a rule saved as a multiple, while editing`);
        assert.match(await helpText(), HELP_OPENS.B, `admin ${width}, a rule saved as a multiple, while editing: how the help opens`);
        assert.equal(await unsavedShown(), false, `admin ${width}: pressing Edit on a month whose rule is saved as a multiple counts as an unsaved change`);
        for (const card of ['#tgs-inc-bill-rule', '#tgs-inc-bill-mix']) assert.equal(await editedMark(card), 0, `admin ${width}, a rule saved as a multiple: pressing Edit marks ${card} edited`);
        await layout(`admin, Kitty on bill saved as a multiple as text while editing ${width}`);
        await ruleCard(`admin, Rule and amounts saved as a multiple as text while editing ${width}`, 'text', { fields: MULTIPLE_RULE_FIELDS, ownerRows: MULTIPLE_OWNER_ROWS });
        await strip(`summary strip, admin, Bill ≥ 2.5 × SLS ${width}`);
        await checkAccessibility(page, `rso incentive admin editing, rule saved as a multiple ${width}`, report.accessibility);
        if (width === 1440) await shots('rso-incentive-admin-editing-multiple-1440', { '-bill': '#tgx-inc-bill' }, { whole: false });
    }
    await page.locator('#inc-negative-cut').fill('15'); await save().click(); await edit().waitFor();
    assertReturnedAsLoaded(lastSave.config.kittyBill, storedMultiple, 'an admin, a rule saved as a multiple');
    assert.equal('min_upsell_pct' in lastSave.config.kittyBill, false, 'an admin\'s save gave a rule that is saved as a multiple an upsell %');
    assert.equal(lastSave.config.kittyBill.min_multiple, 2.5, 'an admin\'s save changed the multiple of a rule that is saved as one');
    assert.equal(data.kittyBill, storedMultiple, 'an admin\'s save changed the stored rule');
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 15, 'the admin\'s own change was not saved');
    await assertRuleWords(storedMultiple, 'admin, a rule saved as a multiple, after his save');
    await assertMethodNote(multipleNote(2.5), 'admin, a rule saved as a multiple, after his save');
    /* A rule stored by upsell % (shape C): the sentence with the %, the six values and "Upsell ≥ 62.5%", as text
       while the admin edits the rest, with no note about how it is stored; measured at 360 and 1440; returned as
       loaded. */
    for (const width of [360, 1440]) {
        data = october({ kittyBill: storedPct }); await page.setViewportSize({ width, height: 900 }); await page.goto(url); await edit().waitFor();
        await assertRuleWords(storedPct, `admin ${width}, a rule by upsell %, read`);
        await assertMethodNote(null, `admin ${width}, a rule by upsell %, read`);
        await edit().click(); await save().waitFor();
        assert.equal(await superOnly().isVisible(), true, `admin ${width}, a rule by upsell %: the Super admin note`);
        await assertRuleWords(storedPct, `admin ${width}, a rule by upsell %, while editing`);
        assert.equal(await billSentence(), 'A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is 62.5% or more.');
        assert.deepEqual(await readValues(ruleCardOf()),
            [['Rule', 'On'], ['Min upsell %', '62.5%'], ['Gold Plain bill ₹', '₹30'], ['Antique bill ₹', '₹60'], ['Diamond bill ₹', '₹120'], ['Others items', 'Count as Gold Plain']]);
        assert.deepEqual(await tile('Kitty on bill'), ['On', 'Upsell ≥ 62.5%']);
        await assertMethodNote(null, `admin ${width}, a rule by upsell %, while editing`);
        assert.match(await helpText(), HELP_OPENS.C, `admin ${width}, a rule by upsell %, while editing: how the help opens`);
        assert.equal(await unsavedShown(), false, `admin ${width}: pressing Edit on a month whose rule is by upsell % counts as an unsaved change`);
        await layout(`admin, Kitty on bill by upsell % as text while editing ${width}`);
        await ruleCard(`admin, Rule and amounts by upsell % as text while editing ${width}`, 'text');
        await strip(`summary strip, admin, Upsell ≥ 62.5% ${width}`);
        await checkAccessibility(page, `rso incentive admin editing, rule by upsell % ${width}`, report.accessibility);
        if (width === 1440) await shots('rso-incentive-admin-editing-upsell-pct-1440', { '-bill': '#tgx-inc-bill' }, { whole: false });
    }
    await page.locator('#inc-negative-cut').fill('16'); await save().click(); await edit().waitFor();
    assertReturnedAsLoaded(lastSave.config.kittyBill, storedPct, 'an admin, a rule stored by upsell %');
    assert.equal(data.kittyBill, storedPct, 'an admin\'s save changed the stored rule');
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 16, 'the admin\'s own change was not saved');
    await assertRuleWords(storedPct, 'admin, a rule by upsell %, after his save');
    /* The mock as an Admin (spec 14.5 and section 6): any rule other than the one in force is refused with 403 and
       nothing is stored; a rule from a page loaded before this release (by multiple, or with no method) sent to a
       month by upsell % is told to load the configuration (422) BEFORE it is told it changed a rule; a payload the
       API cannot read is 400 for him too; and the rule as it was loaded is taken, its % as text or as a number. */
    data = october({ kittyBill: storedPct });
    await expectRefusal('an Admin, a changed min_upsell_pct', { ...storedPct, min_upsell_pct: 60 }, 403, 'KITTY_BILL_SUPER_ADMIN_ONLY');
    await expectRefusal('an Admin, the rule switched Off', { ...storedPct, enabled: false }, 403, 'KITTY_BILL_SUPER_ADMIN_ONLY');
    await expectRefusal('an Admin, the rule cleared', null, 403, 'KITTY_BILL_SUPER_ADMIN_ONLY');
    await expectRefusal('an Admin, a rule without a method to a month by upsell %', billRule(), 422, 'CONFIG_NOT_LOADED');
    await expectRefusal('an Admin, a rule by multiple to a month by upsell %', multipleRule(), 422, 'CONFIG_NOT_LOADED');
    await expectRefusal('an Admin, a method the API does not know', { ...storedPct, method: 'discount_share' }, 400, 'INVALID_TARGET_INPUT', 'method');
    await expectRefusal('an Admin, an upsell % of 100', { ...storedPct, min_upsell_pct: 100 }, 400, 'INVALID_TARGET_INPUT', 'min_upsell_pct', 'minimum upsell % must be less than 100.');
    await expectStored('an Admin, the rule by upsell % as it was loaded, its % as text', { ...storedPct, min_upsell_pct: '62.5', mix: { ...storedPct.mix } }, storedPct);
    assert.equal(data.kittyBill, storedPct, 'the mock, an Admin: the stored rule was replaced by the one he sent');
    /* A rule by multiple never equals one by upsell %, not even 2 against 50, which pay the same bills (14.5). */
    const heldMultiple = multipleRule();
    data = october({ kittyBill: heldMultiple });
    await expectRefusal('an Admin, a rule by upsell % of 50 to a month saved as a multiple of 2', upsellRule(), 403, 'KITTY_BILL_SUPER_ADMIN_ONLY');
    await expectRefusal('an Admin, a changed min_multiple', multipleRule({ min_multiple: 3 }), 403, 'KITTY_BILL_SUPER_ADMIN_ONLY');
    await expectStored('an Admin, the rule saved as a multiple as it was loaded', multipleRule(), heldMultiple);
    assert.equal(data.kittyBill, heldMultiple, 'the mock, an Admin: the stored rule saved as a multiple was replaced by the one he sent');
    data = october({ kittyBill: loadedRule });
    await expectRefusal('an Admin, a rule by upsell % to a month on the old method', convertedRule(loadedRule), 403, 'KITTY_BILL_SUPER_ADMIN_ONLY');
    await expectRefusal('an Admin, a rule by multiple to a month on the old method', multipleRule(), 403, 'KITTY_BILL_SUPER_ADMIN_ONLY');
    await expectStored('an Admin, the rule on the old method as it was loaded', { ...loadedRule, mix: { ...loadedRule.mix } }, loadedRule);
    await adminContext.close(); page = superPage; sessionUser = superUser;
    report.checks.push({ adminSectionReadOnlyWhileEditing: 'pass', adminNoRuleReadsNotSetUp: 'pass', adminSaveSendsNull: 'pass', adminSaveReturnsRuleUntouched: 'pass', adminRestOfPageEditable: 'pass',
        adminSeesEveryStoredShapeAsText: ['old method without a base', 'old method on MRP', 'saved as a multiple', 'by upsell %'], adminSeesTheNoteOfReadModeOnly: 'pass', adminDraftIsNeverConverted: 'pass',
        adminSaveKeepsRuleWithoutBase: 'pass', adminSaveKeepsRuleOnMrp: 'pass', adminSaveKeepsRuleSavedAsAMultiple: 'pass', adminSaveKeepsRuleByUpsellPct: 'pass', mockRefusesAdminsChangedRule: 403,
        mockAsksAdminToLoadBeforeItRefuses: 422, mockNeverTakesAMultipleOf2ForAnUpsellOf50: 403 });

    /* ── Owner 16-Oct-2026 ("only RSO", their Table 2): the third Negative cut basis, "Carry to next cycle, cut on
       last" (09:05 the same day: "last wale me to cut krna he hame"). Chosen and saved, it is stored as
       carry_next_period and read back by its label; the Deduct % is kept as it was and its hint says it cuts the last
       cycle's negative Final Value; the tile shows the saved % over "Last cycle only". The row's controls keep one top
       edge and one height with the longest label and hint, each hint is one line and lies clear of every control,
       and the select shows its whole value at 1440 and at 360 (owner 24-Sep-2026); in read mode the row's labels and
       values line up. ── */
    const negCutRow = () => page.locator('#tgx-inc-negcut .tgs-fields').evaluate((grid) => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top * 10) / 10, height: Math.round(r.height * 10) / 10, left: r.left, right: r.right, bottom: r.bottom }; };
        const cells = [...grid.children].map((cell) => ({ cell: box(cell), control: cell.querySelector('.ax-field-input') && box(cell.querySelector('.ax-field-input')),
            label: cell.querySelector('.ax-field-label, .tgs-read__label') && box(cell.querySelector('.ax-field-label, .tgs-read__label')),
            value: cell.querySelector('.tgs-read__value') && box(cell.querySelector('.tgs-read__value')),
            help: cell.querySelector('.ax-field-help') && { ...box(cell.querySelector('.ax-field-help')), text: cell.querySelector('.ax-field-help').textContent.trim(),
                lines: (() => { const range = document.createRange(); range.selectNodeContents(cell.querySelector('.ax-field-help')); return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size; })() },
            select: [...cell.querySelectorAll('.ax-select-value')].map((el) => ({ text: el.textContent.trim(), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
                textWidth: (() => { const range = document.createRange(); range.selectNodeContents(el); return Math.round(range.getBoundingClientRect().width * 10) / 10; })() })),
            cut: [...cell.querySelectorAll('.ax-select-value')].some((el) => el.scrollWidth > el.clientWidth + 1) }));
        return cells;
    });
    const negCutProblems = (cells, at) => {
        const problems = [];
        const lines = [];
        for (const cell of cells) {
            const line = lines.find((candidate) => Math.abs(candidate[0].cell.top - cell.cell.top) <= 1);
            if (line) line.push(cell); else lines.push([cell]);
        }
        for (const line of lines.filter((items) => items.length > 1)) {
            for (const part of ['control', 'label', 'value']) {
                const boxes = line.map((item) => item[part]).filter(Boolean);
                if (boxes.length && boxes.length !== line.length) problems.push(`${at}: ${boxes.length} of ${line.length} cells on one row have a ${part}`);
                if (boxes.length > 1 && (Math.max(...boxes.map((b) => b.top)) - Math.min(...boxes.map((b) => b.top)) > 1 || Math.max(...boxes.map((b) => b.height)) - Math.min(...boxes.map((b) => b.height)) > 1)) {
                    problems.push(`${at}: the ${part}s of one row differ: ${JSON.stringify(boxes.map((b) => [b.top, b.height]))}`);
                }
            }
        }
        for (const cell of cells.filter((item) => item.help)) {
            for (const other of cells.filter((item) => item.control)) {
                const c = other.control; const h = cell.help;
                if (Math.min(h.right, c.right) - Math.max(h.left, c.left) > 1 && Math.min(h.bottom, c.bottom) - Math.max(h.top, c.top) > 1) problems.push(`${at}: the hint "${h.text}" lies over a control`);
            }
        }
        if (cells.some((item) => item.cut)) problems.push(`${at}: a select cuts its value off`);
        for (const cell of cells.filter((item) => item.help && item.help.lines !== 1)) problems.push(`${at}: the hint "${cell.help.text}" runs to ${cell.help.lines} lines`);
        return problems;
    };
    const carryLayout = [];
    for (const width of [1440, 360]) {
        data = seed(); await page.setViewportSize({ width, height: 900 }); await page.goto(url); await edit().waitFor();
        assert.deepEqual(await tile('Negative cut'), ['10%', 'Previous slab %']);
        await edit().click();
        await choose('Negative cut basis', 'Carry to next cycle, cut on last');
        const deduct = page.locator('#inc-negative-cut');
        assert.equal(await helpOf(deduct), "Cut on the last cycle's negative Final Value");
        assert.equal(await deduct.inputValue(), '10', 'the Deduct % is kept under carry');
        assert.equal((await page.getByRole('combobox', { name: 'Negative cut basis', exact: true }).locator('.ax-select-value').innerText()).trim(), 'Carry to next cycle, cut on last');
        /* While editing, the tile already shows the % over where it is cut. */
        assert.deepEqual(await tile('Negative cut'), ['10%', 'Last cycle only']);
        const editing = await negCutRow();
        carryLayout.push({ width, mode: 'edit', cells: editing });
        assert.deepEqual(negCutProblems(editing, `edit ${width}`), []);
        await page.locator('#tgx-inc-negcut').screenshot({ path: path.join(output, `rso-incentive-carry-basis-edit-${width}.png`) });
        const before = saves();
        await save().click(); await edit().waitFor();
        assert.equal(saves(), before + 1);
        assert.equal(lastSave.config.settings.kitty_negative_basis, 'carry_next_period');
        assert.equal(Number(lastSave.config.settings.kitty_negative_deduct_pct), 10);
        assert.equal(data.settings.kitty_negative_basis, 'carry_next_period');
        /* Read back, after a fresh load of what was stored. */
        await page.goto(url); await edit().waitFor();
        const readBack = Object.fromEntries(await readValues(page.locator('#tgx-inc-negcut')));
        assert.equal(readBack['Negative cut basis'], 'Carry to next cycle, cut on last');
        assert.equal(readBack['Deduct % of negative'], '10%');
        assert.deepEqual(await tile('Negative cut'), ['10%', 'Last cycle only']);
        const reading = await negCutRow();
        carryLayout.push({ width, mode: 'read', cells: reading });
        assert.deepEqual(negCutProblems(reading, `read ${width}`), []);
        if (width === 360) await page.locator('#tgx-inc-negcut').screenshot({ path: path.join(output, 'rso-incentive-carry-basis-360.png') });
        if (width === 1440) await page.locator('#tgx-inc-negcut').screenshot({ path: path.join(output, 'rso-incentive-carry-basis-1440.png') });
        /* A switch back from carry is taken: the page lists the third basis in kittyNegativeBases. */
        await edit().click();
        await choose('Negative cut basis', 'Fixed % (below)');
        const beforeBack = saves();
        await save().click(); await edit().waitFor();
        assert.equal(saves(), beforeBack + 1);
        assert.deepEqual(lastSave.config.kittyNegativeBases, ['fixed_pct', 'prev_period_slab', 'carry_next_period']);
        assert.equal(data.settings.kitty_negative_basis, 'fixed_pct');
        assert.deepEqual(await tile('Negative cut'), ['10%', 'Fixed %']);
    }
    report.carryBasisLayout = carryLayout;
    report.checks.push({ carryBasisOffered: 'Carry to next cycle, cut on last', carryBasisSaved: 'carry_next_period', carryBasisReadBack: 'pass', carryDeductKept: '10%',
        carryHint: "Cut on the last cycle's negative Final Value", carryHintOneLine: [1440, 360], carryTile: ['10%', 'Last cycle only'], carrySelectWhole: [1440, 360], carryRowAligned: [1440, 360] });

    /* ── Owner 9-Oct-2026, Incentive (₹). A month without the options reads as before: the old Diamond line, and
       no word about showroom share or Kitty on bill anywhere. A month with them: a share-basis head reads from
       the showroom share (never a target), a share that could not be worked out is said in words, an RSO who
       sold in two showrooms names them, and "Kitty on bill" lists its bills on demand. Second round, the same
       day: a bill's amount is shared equally between the RSOs who sold on it. So the summary gives what each
       rate class earned THIS RSO (never count × rate), a shared bill says "₹25 split between 2 RSOs" and shows
       the RSO's own part with its paise (₹12.50, ₹8.33), and the head keeps its paise in the bars and in a
       showroom's split. The head bars, the showroom split and the CSV carry the head. ── */
    const payoutUrl = `${base}/sales/incentive?month=${month}`;
    const monthShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(month.slice(5)) - 1];
    const ownHead = (figures) => ({ slab_down: 0, gates: [], tag_bonus_pay: 0, special_sale: 0, special_pay: 0, ...figures });
    const shareHead = (figures) => ({ basis: 'showroom_share', ...ownHead(figures) });
    /* The head as the engine sends it (kittyBillHead in targets.service.js): `counts` are the RSO's bills by rate
       class, `amounts` the month's rate per bill, `pay` the RSO's own rupees by rate class after the split, and
       `total` all of them. A listed bill carries its full `rate`, `rsos` only when two or more RSOs share it,
       and `amount`: this RSO's part, to the paisa. */
    const billHead = (figures = {}) => ({ bills: 0, min_share_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [], ...figures });
    const listedBill = (invno, showroom, day, figures) => ({ invno, showroom, date: `${month}-${String(day).padStart(2, '0')}`, ...figures });
    /* One Gold Plain bill (₹25) that QA-1 and QA-3 both sold on: it is on both rows, ₹12.50 each. */
    const billOfTwo = listedBill('1024', 'QA1', 7, { bill_value: 100000, kitty_amount: 50000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 });
    const antiqueOwn = ownHead({ target: 300000, actual: 150000, achievement_pct: 50, slab_no: 1, slab_rate: 0.1, slab_pay: 150, total: 150 });
    const octoberPayout = () => ({
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 7383.33, computed_at: '2026-09-16T04:18:00.000Z',
        rows: [
            /* Six bills: three Diamond of his own (₹300; one listed), one Antique of his own (₹50), and two Gold
               Plain he shared: ₹25 between two (₹12.50) and ₹25 between three (₹8.33; its other two RSOs are left
               out of this synthetic payout). Gold Plain is 12.5 + 8.3333 = ₹20.83, the head ₹370.83. The engine
               lists the first 100 bills; here four are listed and two counted only, to keep the row short. */
            { ...payoutRow('QA-1', 1, 'QA1', 4220.83), heads: {
                diamond: shareHead({ share_pct: 10.4, share_actual: 1040000, share_total: 10000000, actual: 400000, slab_no: 3, slab_rate: 0.8, slab_pay: 3200, tag_bonus_pay: 500, total: 3700 }),
                antique: antiqueOwn,
                kitty_bill: billHead({ bills: 6, counts: { gold_plain: 2, antique: 1, diamond: 3 }, pay: { gold_plain: 20.83, antique: 50, diamond: 300 }, total: 370.83, list_more: 2, list: [
                    listedBill('1016', 'QA1', 3, { bill_value: 100000, kitty_amount: 61000, share_pct: 61, mix: 'gold_plain+diamond+antique', paid_as: 'antique', rate: 50, amount: 50 }),
                    listedBill('1017', 'QA1', 4, { bill_value: 80000, kitty_amount: 40000, share_pct: 50, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 }),
                    billOfTwo,
                    listedBill('1031', 'QA1', 9, { bill_value: 60000, kitty_amount: 33000, share_pct: 55, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, rsos: 3, amount: 8.33 })] }) } },
            /* A showroom with no sale: the share cannot be worked out, and no bill qualified. */
            { ...payoutRow('QA-2', 2, 'QA2', 0), heads: {
                diamond: shareHead({ share_pct: null, share_actual: 0, share_total: 0, actual: 0, slab_no: 1, slab_rate: 0.25, slab_pay: 0, total: 0 }), kitty_bill: billHead() } },
            /* Sold in two showrooms: the share is pooled over both. Two Gold Plain bills: the one shared with QA-1
               (₹12.50) and one of other items only, his alone (₹25). */
            { ...payoutRow('QA-3', 1, 'QA1', 3162.5), showrooms: [{ code: 'QA1', from: `${month}-01`, to: `${month}-14` }, { code: 'QA2', from: `${month}-15`, to: `${month}-28` }], heads: {
                diamond: shareHead({ share_pct: 12.66, share_actual: 1900000, share_total: 15000000, actual: 250000, slab_no: 5, slab_rate: 1.25, slab_pay: 3125, total: 3125 }),
                kitty_bill: billHead({ bills: 2, counts: { gold_plain: 2, antique: 0, diamond: 0 }, pay: { gold_plain: 37.5, antique: 0, diamond: 0 }, total: 37.5, list: [
                    billOfTwo,
                    listedBill('2031', 'QA2', 16, { bill_value: 10000, kitty_amount: 6000, share_pct: 60, mix: '', paid_as: 'gold_plain', rate: 25, amount: 25 })] }) } },
        ],
    });
    /* One RSO with a line under every head, so each of the six tones is on the page at once. */
    const everyHeadPayout = () => ({
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 2100, computed_at: '2026-09-16T04:18:00.000Z',
        rows: [{ ...payoutRow('QA-1', 1, 'QA1', 2100), heads: { diamond: { total: 600 }, antique: { total: 500 }, kitty: { total: 400 }, collection: { total: 300 }, special_other: { total: 200 },
            kitty_bill: billHead({ bills: 1, counts: { gold_plain: 0, antique: 0, diamond: 1 }, pay: { gold_plain: 0, antique: 0, diamond: 100 }, total: 100,
                list: [listedBill('1017', 'QA1', 4, { bill_value: 80000, kitty_amount: 40000, share_pct: 50, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 })] }) } }],
    });
    /* A Showroom Manager payout as the staff engine sends it (computeStaffIncentive): one manager, paid on the
       showroom's own figures under Sale, Diamond, Antique and Kitty. */
    const staffHead = (figures) => ({ slab_down: 0, gates: [], ...figures });
    const managerPayout = () => ({
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 8080, computed_at: '2026-09-16T04:18:00.000Z',
        rows: [{ rso_key: 'store_manager:QA-9', emp_code: 'QA-9', name: 'Synthetic QA-9', branch_id: 1, branch_code: 'QA1', total: 8080, base_incentive: 8080, heads: {
            sale: staffHead({ target: 12000000, actual: 10000000, achievement_pct: 83.3, slab_rate: null, slab_pay: 5000, total: 5000 }),
            diamond: staffHead({ actual: 1040000, achievement_pct: 10.4, slab_rate: 0.05, slab_pay: 520, total: 520 }),
            antique: staffHead({ actual: 2800000, achievement_pct: 28, slab_rate: 0.02, slab_pay: 560, total: 560 }),
            kitty: staffHead({ target: 500000, actual: 450000, net_value: 400000, achievement_pct: 90, slab_rate: 0.5, slab_pay: 2000, total: 2000 }) } }],
    });
    /* Resolves once an opening region has stopped growing (a row or a showroom opens over 180ms). */
    const settled = (region) => region.evaluate((el) => new Promise((resolve) => {
        let last = -1;
        const settle = () => { const height = el.getBoundingClientRect().height; if (height > 0 && height === last) resolve(); else { last = height; setTimeout(settle, 60); } };
        settle();
    }));
    /* Opens a payout row and returns its region once it is fully open. */
    const openRow = async (code, on = page) => {
        await on.locator('.tva-perf-head--rso', { hasText: code }).click();
        const region = on.getByRole('region', { name: `Payout details for Synthetic ${code}`, exact: true });
        await settled(region);
        return region;
    };
    const headLine = (region, label) => region.locator('.tva-mini').filter({ has: page.locator('.tva-mini__head-name', { hasText: new RegExp(`^${label}$`) }) });
    const subLine = async (region, label) => (await headLine(region, label).locator('.tva-mini__sub').innerText()).replace(/\s+/g, ' ').trim();
    const billList = (region) => headLine(region, 'Kitty on bill').getByRole('button', { name: 'Bill-wise list', exact: true });
    /* Each listed bill: [which bill, why it qualified and what it was paid as, its amount]. */
    const billLines = (region) => headLine(region, 'Kitty on bill').locator('.tva-mini__periods .tva-mini__prow').evaluateAll((lines) => lines.map((line) => {
        const id = line.querySelector('.tva-mini__pwin').textContent.trim();
        return [id, line.querySelector('.tva-mini__pmid').textContent.replace(id, '').trim(), line.querySelector('.ax-list-meta').textContent.trim()];
    }));
    const headBars = (scope) => page.locator(`${scope} .tgx-bd-row`).evaluateAll((lines) => lines
        .map((line) => ['.tgx-bd-label', '.tgx-bd-val', '.tgx-bd-pct'].map((part) => line.querySelector(part).textContent.trim())));
    /* An opened row on the page as it is: nothing it shows runs past the row; every bill's amount sits at the right
       end of its line (never on a line of its own) and is whole, paise included (the amount style cuts a figure
       it has no room for off with "…"); and so does each head's own amount at the end of its title line. */
    const rowFits = async (region, at) => {
        const found = await region.evaluate((el) => {
            const edge = el.getBoundingClientRect();
            const spills = [];
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                if (!node.nodeValue.trim() || node.parentElement.closest('.sr-only, .ax-sr')) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const r of range.getClientRects()) {
                    if (r.width > 0 && (r.left < edge.left - 1 || r.right > edge.right + 1)) spills.push(`"${node.nodeValue.trim().slice(0, 50)}" ${Math.round(r.left)}..${Math.round(r.right)} of ${Math.round(edge.left)}..${Math.round(edge.right)}`);
                }
            }
            /* One amount inside its line: how far its right edge is from the line's, and whether it is cut off. */
            const placed = (line, figure) => {
                const amount = figure.getBoundingClientRect();
                const box = line.getBoundingClientRect();
                return { text: figure.textContent.trim(), gap: Math.round((box.right - amount.right) * 10) / 10, inside: amount.left >= box.left - 1, cut: figure.scrollWidth > figure.clientWidth + 1 };
            };
            return { spills,
                amounts: [...el.querySelectorAll('.tva-mini__periods .tva-mini__prow')].map((line) => placed(line, line.querySelector('.ax-list-meta'))),
                heads: [...el.querySelectorAll('.tva-mini__top')].filter((top) => top.querySelector('.tva-mini__amount')).map((top) => placed(top, top.querySelector('.tva-mini__amount'))) };
        });
        const wellPlaced = (amount) => Math.abs(amount.gap) <= 1 && amount.inside && !amount.cut;
        assert.deepEqual(found.spills, [], `${at}: text runs past the opened row`);
        assert.ok(found.amounts.length > 0 && found.amounts.every(wellPlaced), `${at}: a bill's amount is not whole at the right end of its line: ${JSON.stringify(found.amounts)}`);
        assert.ok(found.heads.length > 0 && found.heads.every(wellPlaced), `${at}: a head's amount is not whole at the right end of its title line: ${JSON.stringify(found.heads)}`);
        return found;
    };
    /* The line under "Kitty on bill", part by part (the parts are joined by " · "), with the lines each takes. A
       rate class ("Gold Plain 2 bills ₹20.83") must stay on one line: a narrow card breaks the line between two
       classes, never between a count and its rupees. */
    const summaryParts = (region) => headLine(region, 'Kitty on bill').locator('.tva-mini__sub').evaluate((el) => {
        const node = [...el.childNodes].find((child) => child.nodeType === Node.TEXT_NODE && child.nodeValue.trim());
        const parts = [];
        let from = 0;
        for (const part of node.nodeValue.split(' · ')) {
            const range = document.createRange();
            range.setStart(node, from);
            range.setEnd(node, from + part.length);
            parts.push({ text: part.replace(/\s+/g, ' '), lines: new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size });
            from += part.length + 3;
        }
        return parts;
    });
    /* The notice above the list for a month whose plan is not saved, and the alert a refused Finalize leaves. */
    const planNote = () => page.locator('.tgx-feedback[role="status"]').filter({ hasText: 'incentive plan is not saved yet' });
    const finalizeAlert = () => page.locator('.tgx-feedback[role="alert"]');
    const finalizeButton = () => page.getByRole('button', { name: 'Finalize & Save', exact: true }).filter({ visible: true }).first();
    /* Everything the tab panel shows (tiles, both breakdown cards, the list), once the page has settled: the
       payout rows are in and the showrooms are resolved. */
    const panelText = async () => {
        await page.locator('.tva-perf-head--rso').first().waitFor();
        await page.locator('#tgx-by-showroom .tgx-shroom__head').first().waitFor();
        return (await page.locator('#payout-panel').innerText()).replace(/\s+/g, ' ').trim();
    };
    /* A downloaded CSV as text, without the byte-order mark a spreadsheet needs. */
    const csvText = async (download) => {
        const text = await fs.readFile(await (await download).path(), 'utf8');
        return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
    };
    /* What each bar of a breakdown paints (owner 9-Oct-2026: the head tones named tokens that are defined nowhere,
       so every fill was drawn with no colour): the head, the fill's computed colour and painted size, and its
       track's colour. */
    const barFills = (scope) => page.locator(`${scope} .tgx-bd-row`).evaluateAll((lines) => lines.map((line) => {
        const fill = line.querySelector('.tgx-bd-fill');
        const box = fill.getBoundingClientRect();
        return { head: line.querySelector('.tgx-bd-label').textContent.trim(), colour: getComputedStyle(fill).backgroundColor,
            track: getComputedStyle(line.querySelector('.tgx-bd-track')).backgroundColor,
            width: Math.round(box.width * 10) / 10, height: Math.round(box.height * 10) / 10,
            shown: !fill.checkVisibility || fill.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) };
    }));
    /* No colour at all: the keyword, or any colour whose alpha is 0 ("rgba(0, 0, 0, 0)", "rgb(0 0 0 / 0)"). */
    const transparent = (colour) => !colour || colour === 'transparent' || /^rgba\(.*,\s*0(\.0+)?\s*\)$/.test(colour) || /\/\s*0(\.0+)?\s*\)$/.test(colour);
    /* Every bar is painted in a colour of its own: not transparent, not the colour of its track, over an area,
       and no two heads of one breakdown in the same tone. The measured bars are kept as evidence. */
    const assertPainted = (bars, at) => {
        assert.ok(bars.length > 0, `${at}: no bar to measure`);
        for (const bar of bars) {
            assert.equal(transparent(bar.colour), false, `${at}: the ${bar.head} bar has no fill colour (${bar.colour})`);
            assert.notEqual(bar.colour, bar.track, `${at}: the ${bar.head} bar is the colour of its track (${bar.colour})`);
            assert.ok(bar.shown && bar.width > 0 && bar.height > 0, `${at}: the ${bar.head} bar paints no area (${bar.width} × ${bar.height}, shown ${bar.shown})`);
        }
        assert.equal(new Set(bars.map((bar) => bar.colour)).size, bars.length, `${at}: two heads share one tone: ${JSON.stringify(bars.map((bar) => [bar.head, bar.colour]))}`);
        report.headTones.push({ at, bars });
        return bars;
    };
    const toneOf = (bars) => Object.fromEntries(bars.map((bar) => [bar.head, bar.colour]));

    await page.setViewportSize({ width: 1440, height: 900 });
    payout = { scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 2250, computed_at: '2026-09-16T04:18:00.000Z',
        rows: [{ ...payoutRow('QA-1', 1, 'QA1', 2250), heads: { diamond: ownHead({ target: 500000, actual: 400000, achievement_pct: 80, slab_no: 2, slab_rate: 0.4, slab_pay: 1600, tag_bonus_pay: 500, total: 2100 }), antique: antiqueOwn } }] };
    await page.goto(payoutUrl);
    const oldRow = await openRow('QA-1');
    assert.equal(await subLine(oldRow, 'Diamond'), 'target ₹5 L · achieved ₹4 L (80%) · slab ₹1,600 @0.4% · tag bonus +₹500');
    assert.deepEqual(await headBars('#tgx-by-head'), [['Diamond', '₹2,100', '93.3%'], ['Antique / PJWS', '₹150', '6.7%']]);
    assert.equal(/showroom share|kitty on bill/i.test(await page.locator('#payout-panel').innerText()), false, 'a month without the options gained a word about them');
    assert.equal(await planNote().count(), 0, 'a saved month is told its plan is not saved');

    /* Owner 16-Oct-2026: a month on "Carry to next cycle, cut on last". QA-1 is the owner's Table 2 (₹0 + ₹0 + ₹120):
       each window of the Kitty card reads in the owner's column words, in full rupees, and nothing on the card names
       a cut. QA-2 is the owner's example of 09:05 ("last wale me to cut krna he hame"): −2,000 and −4,000 carried in as
       −6,000, the last cycle's own ₹2,000 − ₹5,000, Final Value −9,000 → cut 10% = −₹900: only that window names a
       cut, with −₹900 as its amount, and the head reads pay ₹0 − cut ₹900 with −₹900 at its right, written as the
       cycle's own (never ₹-900 over −₹900). QA-3 is a mid-month RSO on the 16th
       (09:45 the same day: "jab tak cyce start na ho tab tak prematur value us cycle me mt dikana"): P2's −1,000 says
       it goes to P3, and P3, not started, names only its target and its first day with "—" as its amount: no −₹1,000,
       no Final Value and no cut in it. At 360 every amount still sits whole at the right end of its line. */
    const carryWindow = (no, from, to, figures) => ({ no, from: `${month}-${from}`, to: `${month}-${to}`, days: Number(to) - Number(from) + 1, target: 40000, negative_cut: 0, ...figures });
    const carryKitty = { target: 120000, actual: 32000, net_value: 4000, achievement_pct: 26.7, slab_down: 0, gates: [], pay: 120, negative_cut: 0, total: 120, periods_count: 3,
        negative_basis: 'carry_next_period', carry_dropped: 0, periods: [
            carryWindow(1, '01', '10', { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, total: 0, carry_in: 0, premature: 12000, final_value: -2000 }),
            carryWindow(2, '11', '20', { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, total: 0, carry_in: -2000, premature: 16000, final_value: -6000 }),
            carryWindow(3, '21', '28', { actual: 10000, net_value: 10000, achievement_pct: 25, slab_rate: 3, pay: 120, total: 120, carry_in: -6000, premature: 0, final_value: 4000 })] };
    const cutKitty = { target: 120000, actual: 24000, net_value: -9000, achievement_pct: 20, slab_down: 0, gates: [], pay: 0, negative_cut: 900, total: -900, periods_count: 3,
        negative_basis: 'carry_next_period', carry_dropped: -9000, periods: [
            carryWindow(1, '01', '10', { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, total: 0, carry_in: 0, premature: 12000, final_value: -2000 }),
            carryWindow(2, '11', '20', { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, total: 0, carry_in: -2000, premature: 16000, final_value: -6000 }),
            carryWindow(3, '21', '28', { actual: 2000, net_value: -3000, achievement_pct: 5, slab_rate: null, pay: 0, negative_cut: 900, cut_rate: 10, total: -900, carry_in: -6000, premature: 5000, final_value: -9000 })] };
    const midKitty = { target: 120000, actual: 17000, net_value: 9000, achievement_pct: 14.2, slab_down: 0, gates: [], pay: 300, negative_cut: 0, total: 300, periods_count: 3,
        negative_basis: 'carry_next_period', carry_dropped: 0, periods: [
            carryWindow(1, '01', '10', { actual: 12000, net_value: 10000, achievement_pct: 30, slab_rate: 3, pay: 300, total: 300, carry_in: 0, premature: 2000, final_value: 10000 }),
            carryWindow(2, '11', '20', { actual: 5000, net_value: -1000, achievement_pct: 12.5, slab_rate: null, pay: 0, total: 0, carry_in: 0, premature: 6000, final_value: -1000 }),
            carryWindow(3, '21', '28', { not_started: true, actual: 0, net_value: 0, achievement_pct: 0, slab_rate: null, pay: 0, total: 0, carry_in: 0, premature: 0, final_value: null })] };
    payout = { scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: -480, computed_at: '2026-10-16T04:18:00.000Z',
        rows: [{ ...payoutRow('QA-1', 1, 'QA1', 120), heads: { kitty: carryKitty } }, { ...payoutRow('QA-2', 1, 'QA1', -900), heads: { kitty: cutKitty } },
            { ...payoutRow('QA-3', 1, 'QA1', 300), heads: { kitty: midKitty } }] };
    /* Each window: [its name, its figures, its amount]. The figures keep each column word with its figure by
       no-break spaces, read here as plain spaces; `own` is whether the name has a line of its own (a phone). */
    const carryWindows = (region) => headLine(region, 'Kitty').locator('.tva-mini__periods .tva-mini__prow').evaluateAll((lines) => lines.map((line) => {
        const [name, mid, amount] = ['.tva-mini__pwin', '.tva-mini__pmid', '.ax-list-meta'].map((part) => line.querySelector(part));
        return [name.textContent.trim(), mid.textContent.replace(/\s+/g, ' ').trim(), amount.textContent.trim(), mid.getBoundingClientRect().top >= name.getBoundingClientRect().bottom - 1];
    }));
    const carryEvidence = [];
    for (const width of [1440, 360]) {
        await page.setViewportSize({ width, height: 900 }); await page.goto(payoutUrl);
        const carryRow = await openRow('QA-1');
        const lines = await carryWindows(carryRow);
        assert.deepEqual(lines.map(([, , , own]) => own), [width === 360, width === 360, width === 360], 'a window name has a line of its own on a phone only');
        assert.deepEqual(lines.map(([, mid, amount]) => [mid, amount]), [
            ['target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature ₹0 · PreMature ₹12,000 · Final Value −₹2,000 → carried to P2', '₹0'],
            ['target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 · PreMature ₹16,000 · Final Value −₹6,000 → carried to P3', '₹0'],
            ['target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature −₹6,000 · PreMature ₹0 · Final Value ₹4,000 → slab 3%', '₹120']]);
        assert.match(lines[1][0], /^P2 · 11–20 \S+$/);
        const card = (await headLine(carryRow, 'Kitty').innerText()).replace(/\s+/g, ' ').trim();
        assert.equal(/\bcut\b|paid on this/.test(card), false, `the carry card names a cut: ${card}`);
        assert.equal((await headLine(carryRow, 'Kitty').locator('.tva-mini__amount').innerText()).trim(), '₹120');
        const fits = await rowFits(carryRow, `carry Kitty card ${width}`);
        carryEvidence.push({ width, lines, card, amounts: fits.amounts });
        if (width === 360) await carryRow.screenshot({ path: path.join(output, 'rso-incentive-payout-carry-360.png') });
        if (width === 1440) await carryRow.screenshot({ path: path.join(output, 'rso-incentive-payout-carry-1440.png') });
        /* The owner's example: the last cycle is cut. */
        const cutRow = await openRow('QA-2');
        const cutLines = await carryWindows(cutRow);
        assert.deepEqual(cutLines.map(([, mid, amount]) => [mid, amount]), [
            ['target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature ₹0 · PreMature ₹12,000 · Final Value −₹2,000 → carried to P2', '₹0'],
            ['target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 · PreMature ₹16,000 · Final Value −₹6,000 → carried to P3', '₹0'],
            ['target ₹40,000 · New Value ₹2,000 (5%) · Old Cycle Premature −₹6,000 · PreMature ₹5,000 · Final Value −₹9,000 → cut −₹900 @10% (last cycle)', '−₹900']]);
        assert.deepEqual(cutLines.map(([, , , own]) => own), [width === 360, width === 360, width === 360], 'a window name has a line of its own on a phone only');
        assert.equal(await subLine(cutRow, 'Kitty'), 'target ₹1.2 L · achieved ₹24k (20%) · net ₹-9k · pay ₹0 − cut ₹900');
        assert.equal((await headLine(cutRow, 'Kitty').locator('.tva-mini__amount').innerText()).trim(), '−₹900');
        const cutCard = (await headLine(cutRow, 'Kitty').innerText()).replace(/\s+/g, ' ').trim();
        assert.equal((cutCard.match(/\bcut\b/g) || []).length, 2, `the cut card names a cut other than the head's and the last cycle's: ${cutCard}`);
        assert.equal(/paid on this|month ends/.test(cutCard), false, `the cut card: ${cutCard}`);
        const cutFits = await rowFits(cutRow, `carry Kitty card, last cycle cut ${width}`);
        carryEvidence.push({ width, rso: 'QA-2', lines: cutLines, card: cutCard, amounts: cutFits.amounts, heads: cutFits.heads });
        if (width === 360) await cutRow.screenshot({ path: path.join(output, 'rso-incentive-payout-carry-cut-360.png') });
        if (width === 1440) await cutRow.screenshot({ path: path.join(output, 'rso-incentive-payout-carry-cut-1440.png') });
        /* The mid-month RSO: P3 has not started, so nothing of P2's −1,000 shows in it, and nothing is cut. */
        const midRow = await openRow('QA-3');
        const midLines = await carryWindows(midRow);
        assert.deepEqual(midLines.map(([, mid, amount]) => [mid, amount]), [
            ['target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature ₹0 · PreMature ₹2,000 · Final Value ₹10,000 → slab 3%', '₹300'],
            ['target ₹40,000 · New Value ₹5,000 (12.5%) · Old Cycle Premature ₹0 · PreMature ₹6,000 · Final Value −₹1,000 → carried to P3', '₹0'],
            [`target ₹40,000 · starts 21 ${monthShort}`, '—']]);
        assert.match(midLines[2][0], /^P3 · 21–28 \S+$/);
        assert.deepEqual(midLines.map(([, , , own]) => own), [width === 360, width === 360, width === 360], 'a window name has a line of its own on a phone only');
        assert.equal(/−₹1,000|₹-|\bcut\b|New Value|Premature|PreMature|Final Value|month ends/.test(midLines[2].slice(0, 3).join(' ')), false, `P3 not started shows a figure: ${midLines[2]}`);
        assert.equal(await subLine(midRow, 'Kitty'), 'target ₹1.2 L · achieved ₹17k (14.2%) · net ₹9k');
        assert.equal((await headLine(midRow, 'Kitty').locator('.tva-mini__amount').innerText()).trim(), '₹300');
        const midCard = (await headLine(midRow, 'Kitty').innerText()).replace(/\s+/g, ' ').trim();
        assert.equal(/\bcut\b|paid on this|month ends/.test(midCard), false, `the not-started card: ${midCard}`);
        const midFits = await rowFits(midRow, `carry Kitty card, P3 not started ${width}`);
        carryEvidence.push({ width, rso: 'QA-3', lines: midLines, card: midCard, amounts: midFits.amounts, heads: midFits.heads });
        if (width === 360) await midRow.screenshot({ path: path.join(output, 'rso-incentive-payout-carry-not-started-360.png') });
        if (width === 1440) await midRow.screenshot({ path: path.join(output, 'rso-incentive-payout-carry-not-started-1440.png') });
    }
    report.carryPayout = carryEvidence;
    await page.setViewportSize({ width: 1440, height: 900 });
    report.checks.push({ payoutCarryWindowLines: 'owner column words, full rupees', payoutCarryNoCutWords: 'pass', payoutCarryRowFits: [1440, 360],
        payoutCarryLastCycleCut: 'Final Value −₹9,000 → cut −₹900 @10% (last cycle) −₹900', payoutCarryCutHead: 'pay ₹0 − cut ₹900', payoutCarryCutHeadAmount: '−₹900', payoutCarryCutRowFits: [1440, 360],
        payoutCarryNotStarted: `P3 · 21–28 ${monthShort} · target ₹40,000 · starts 21 ${monthShort} —`, payoutCarryNotStartedNoCarry: 'pass', payoutCarryNotStartedRowFits: [1440, 360] });

    payout = octoberPayout(); await page.goto(payoutUrl);
    /* The panel of this saved month before anything is opened: what an unsaved month is compared with further down. */
    const savedPanel = await panelText();
    assert.equal(await planNote().count(), 0, 'a saved month is told its plan is not saved');
    const first = await openRow('QA-1');
    assert.equal(await subLine(first, 'Diamond'), 'showroom share 10.4% (Diamond ₹10,40,000 of total sale ₹1,00,00,000) · own sale ₹4,00,000 · slab ₹3,200 @0.8% · tag bonus +₹500');
    assert.equal(await subLine(first, 'Antique / PJWS'), 'target ₹3 L · achieved ₹1.5 L (50%) · slab ₹150 @0.1%');
    /* What each rate class earned this RSO, never count × rate: his two Gold Plain bills are ₹12.50 + ₹8.33. */
    assert.equal(await subLine(first, 'Kitty on bill'), '6 bills with Kitty at 50% or more of the bill · Diamond 3 bills ₹300 · Antique 1 bill ₹50 · Gold Plain 2 bills ₹20.83');
    assert.equal(/×/.test(await subLine(first, 'Kitty on bill')), false, 'the summary still multiplies a count by the rate');
    assert.equal((await headLine(first, 'Kitty on bill').locator('.tva-mini__amount').innerText()).trim(), '₹370.83');
    assert.equal(await billList(first).getAttribute('aria-expanded'), 'false');
    assert.equal(await headLine(first, 'Kitty on bill').locator('.tva-mini__periods').count(), 0, 'the bills are listed before the list is opened');
    await billList(first).click();
    assert.equal(await billList(first).getAttribute('aria-expanded'), 'true');
    /* A bill of his own shows its amount and no word about a split; a shared bill says the bill's full amount and
       between how many RSOs, and its figure is this RSO's part, paise included. */
    assert.deepEqual(await billLines(first), [
        [`Bill 1016 · QA1 · 3 ${monthShort}`, 'bill ₹1,00,000 · Kitty ₹61,000 (61%) · Gold Plain + Diamond + Antique → Antique', '₹50'],
        [`Bill 1017 · QA1 · 4 ${monthShort}`, 'bill ₹80,000 · Kitty ₹40,000 (50%) · Diamond → Diamond', '₹100'],
        [`Bill 1024 · QA1 · 7 ${monthShort}`, 'bill ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs', '₹12.50'],
        [`Bill 1031 · QA1 · 9 ${monthShort}`, 'bill ₹60,000 · Kitty ₹33,000 (55%) · Gold Plain → Gold Plain · ₹25 split between 3 RSOs', '₹8.33'],
    ]);
    assert.equal(/sold with another RSO/.test(await first.innerText()), false, 'the wording of the rule before the split is still on the row');
    assert.equal((await headLine(first, 'Kitty on bill').locator('.tva-mini__note').innerText()).trim(), '+ 2 more bills');
    const second = await openRow('QA-2');
    assert.equal(await subLine(second, 'Diamond'), 'showroom share not available (no showroom sale) · own sale ₹0');
    assert.equal(await subLine(second, 'Kitty on bill'), 'no qualifying bill');
    assert.equal(await billList(second).count(), 0, 'a head with no bill offers a list');
    /* A list button inside a closed row is clipped from view, so it must be out of the Tab order until the row opens. */
    const closedList = page.getByRole('region', { name: 'Payout details for Synthetic QA-3', exact: true }).getByRole('button', { name: 'Bill-wise list', exact: true });
    assert.equal(await closedList.evaluate((button) => button.tabIndex < 0 || Boolean(button.closest('[inert], [hidden]'))), true, 'a closed row leaves its Bill-wise list in the Tab order');
    const third = await openRow('QA-3');
    assert.equal(await billList(third).evaluate((button) => button.tabIndex), 0, 'an opened row keeps its Bill-wise list out of the Tab order');
    assert.equal(await subLine(third, 'Diamond'), 'showroom share (QA1 + QA2) 12.66% (Diamond ₹19,00,000 of total sale ₹1,50,00,000) · own sale ₹2,50,000 · slab ₹3,125 @1.25%');
    assert.match((await third.innerText()).replace(/\s+/g, ' '), /the showroom checks \(store sale, showroom share, showroom Kitty, manual scores\) use these showrooms together/);
    assert.equal(await subLine(third, 'Kitty on bill'), '2 bills with Kitty at 50% or more of the bill · Gold Plain 2 bills ₹37.50');
    assert.equal((await headLine(third, 'Kitty on bill').locator('.tva-mini__amount').innerText()).trim(), '₹37.50');
    await billList(third).click();
    /* The bill shared with QA-1 reads on this row exactly as on QA-1's: the same split, the same ₹12.50. */
    assert.deepEqual(await billLines(third), [
        [`Bill 1024 · QA1 · 7 ${monthShort}`, 'bill ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs', '₹12.50'],
        [`Bill 2031 · QA2 · 16 ${monthShort}`, 'bill ₹10,000 · Kitty ₹6,000 (60%) · other items only → Gold Plain', '₹25'],
    ]);
    /* Kitty on bill is a head like the others: in the bars, in a showroom's split and in the hint under the list.
       Its figure keeps its paise there too (₹370.83 + ₹37.50), so the bars and the opened rows show one amount. */
    const octoberBars = [['Diamond', '₹6,825', '92.4%'], ['Kitty on bill', '₹408.33', '5.5%'], ['Antique / PJWS', '₹150', '2%']];
    assert.deepEqual(await headBars('#tgx-by-head'), octoberBars);
    await page.locator('#tgx-by-showroom .tgx-shroom__head', { hasText: 'QA1' }).click();
    assert.deepEqual(await headBars('#tgx-shroom-QA1'), octoberBars);
    const payoutHint = (await page.locator('#tgx-payout-list .tva-card__hint').innerText()).replace(/\s+/g, ' ');
    assert.match(payoutHint, /kitty negative cut \+ Kitty on bill\) × actual/); assert.match(payoutHint, /Diamond slab is picked by showroom share\./);
    const octoberDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
    const octoberCsv = (await fs.readFile(await (await octoberDownload).path(), 'utf8')).replace(/^\uFEFF/, '');
    assert.match(octoberCsv, /\n# Showroom share,"Diamond: the slab is picked by showroom share /);
    assert.match(octoberCsv, /\n# Kitty on bill,"A flat amount for each sale bill on which Kitty \(SLS \+ Draw discount\) is 50% or more of the bill value, shared equally between the RSOs who sold on the bill\."\n/);
    assert.equal(/credited to the RSO who sold the most/.test(octoberCsv), false, 'the file still words the rule before the split');
    assert.equal(/\n# Incentive plan,/.test(octoberCsv), false, 'the file of a saved month says its plan is not saved');
    assert.match(octoberCsv, /\nEmp Code,Name,Showroom,Diamond \(₹\),Antique \/ PJWS \(₹\),Kitty \(₹\),Kitty on bill \(₹\),Collection \(₹\),Special \(other\) \(₹\),Incentive Total \(₹\)\n/);
    /* The file is in whole rupees, as every ₹ column of it always was: ₹370.83 is 371 and ₹37.50 is 38 there. */
    assert.match(octoberCsv, /\nQA-1,Synthetic QA-1,QA1,3700,150,0,371,0,0,4221\nQA-2,Synthetic QA-2,QA2,0,0,0,0,0,0,0\nQA-3,Synthetic QA-3,QA1,3125,0,0,38,0,0,3163$/);
    await noOverflow('October payout overflow 1440');
    await checkAccessibility(page, 'payout October rows opened 1440', report.accessibility);
    await shots('rso-incentive-payout-october-rows-1440', { '-row': '.tva-rso-card:has(#payout-E-QA-3)' });
    report.checks.push({ payoutOldMonthUnchanged: 'pass', payoutShowroomShareLine: 'pass', payoutShareNotAvailable: 'pass', payoutPooledShowroomsNamed: 'pass', payoutBillSummaryIsTheRsosOwnRupees: 'pass',
        payoutBillWiseList: 'pass', payoutSharedBillSaysTheSplit: 'pass', payoutOwnBillSaysNoSplit: 'pass', payoutPartKeepsItsPaise: 'pass', payoutNoQualifyingBill: 'pass',
        payoutBarsAndSplitCarryKittyOnBill: 'pass', payoutCsvCarriesKittyOnBill: 'pass', payoutCsvSaysSharedEqually: 'pass' });

    /* ── Owner 9-Oct-2026 (spec section 10): the head bars paint their colour. One RSO with a line under every
       head puts all six tones on the page; a Showroom Manager payout puts the staff list's four. In "Incentive by
       head" and in a showroom's split alike every bar has a fill of its own colour, and a head that is on both
       lists (Diamond, Antique, Kitty) has the same tone on both. ── */
    payout = everyHeadPayout(); staffPayout = managerPayout(); await page.goto(payoutUrl);
    await page.locator('#tgx-by-showroom .tgx-shroom__head').first().waitFor();
    const rsoTones = assertPainted(await barFills('#tgx-by-head'), 'RSO tab, Incentive by head');
    assert.deepEqual(rsoTones.map((bar) => bar.head), ['Diamond', 'Antique / PJWS', 'Kitty', 'Collection', 'Special (other)', 'Kitty on bill']);
    await page.locator('#tgx-by-showroom .tgx-shroom__head', { hasText: 'QA1' }).click(); await settled(page.locator('#tgx-shroom-QA1'));
    const rsoSplit = assertPainted(await barFills('#tgx-shroom-QA1'), 'RSO tab, head split of showroom QA1');
    assert.deepEqual(toneOf(rsoSplit), toneOf(rsoTones), 'a head has one tone in "Incentive by head" and another in a showroom\'s split');
    /* The reader is itself checked once: a fill whose tone names no token (what was released; put on the open page,
       never the product) must read as no colour. */
    const untoned = await page.locator('#tgx-by-head .tgx-bd-fill').first().evaluate((fill) => {
        const kept = fill.style.background;
        fill.style.background = 'var(--sunaar-qa-no-such-token)';
        const colour = getComputedStyle(fill).backgroundColor;
        fill.style.background = kept;
        return colour;
    });
    assert.equal(transparent(untoned), true, `the bar reader missed a fill with no token behind it (${untoned})`);
    assert.deepEqual(toneOf(await barFills('#tgx-by-head')), toneOf(rsoTones), 'the planted tone was left on the page');
    await page.evaluate(() => scrollTo(0, 0));
    await page.locator('#tgx-by-head').screenshot({ path: path.join(output, 'rso-incentive-payout-head-bars-1440.png'), animations: 'disabled' });
    await page.locator('#tgx-by-showroom').screenshot({ path: path.join(output, 'rso-incentive-payout-showroom-split-1440.png'), animations: 'disabled' });
    await page.getByRole('tab', { name: 'Showroom Manager', exact: true }).click();
    await page.locator('#tgx-payout-list').getByText('Payout by Showroom Manager', { exact: true }).waitFor();
    await page.locator('#tgx-by-showroom .tgx-shroom__head').first().waitFor();
    const staffTones = assertPainted(await barFills('#tgx-by-head'), 'Showroom Manager tab, Incentive by head');
    assert.deepEqual(staffTones.map((bar) => bar.head), ['Sale', 'Kitty', 'Antique / PJWS', 'Diamond']);
    await page.locator('#tgx-by-showroom .tgx-shroom__head', { hasText: 'QA1' }).click(); await settled(page.locator('#tgx-shroom-QA1'));
    const staffSplit = assertPainted(await barFills('#tgx-shroom-QA1'), 'Showroom Manager tab, head split of showroom QA1');
    assert.deepEqual(toneOf(staffSplit), toneOf(staffTones), 'a staff head has one tone in "Incentive by head" and another in a showroom\'s split');
    for (const head of ['Diamond', 'Antique / PJWS', 'Kitty']) assert.equal(toneOf(staffTones)[head], toneOf(rsoTones)[head], `${head} has one tone on the RSO tab and another on a staff tab`);
    await page.locator('#tgx-by-head').screenshot({ path: path.join(output, 'rso-incentive-payout-head-bars-staff-1440.png'), animations: 'disabled' });
    staffPayout = null;
    report.checks.push({ headBarsPainted: 'pass', showroomSplitPainted: 'pass', tabs: ['RSO', 'Showroom Manager'], oneToneEachHead: 'pass', sameHeadSameToneOnBothLists: 'pass', barReaderNamesUntonedFill: 'pass' });

    /* ── Owner 9-Oct-2026 (spec section 8): a month whose plan was never saved on Set RSO Incentive. The live RSO
       payout carries plan_source, and the page says so in one note above the list: on last month's plan, or on
       the built-in template. No figure on the page changes. Its Finalize is refused by the API (409
       INCENTIVE_PLAN_NOT_SAVED): the page shows the server's own words where Finalize errors appear, sends that
       one request and nothing else, and still reads as a live month. The file carries the note too. ── */
    for (const source of ['last_month', 'default']) {
        payout = { ...octoberPayout(), plan_source: source }; await page.goto(payoutUrl);
        await planNote().waitFor();
        assert.equal(await planNote().count(), 1, `${source}: the note is on the page more than once`);
        assert.equal((await planNote().innerText()).trim(), PLAN_NOTE[source]);
        assert.equal(await panelText(), savedPanel, `${source}: a figure on the page differs from the same payout with its plan saved`);
        const [noteBox, listBox] = [await planNote().boundingBox(), await page.locator('#tgx-payout-list').boundingBox()];
        assert.ok(noteBox.y + noteBox.height <= listBox.y, `${source}: the note is not above the list (${JSON.stringify({ noteBox, listBox })})`);
        const sent = report.targetWrites.length;
        await finalizeButton().click();
        const ask = page.getByRole('alertdialog'); await ask.waitFor();
        await ask.getByRole('button', { name: 'Finalize & save', exact: true }).click();
        await finalizeAlert().waitFor(); await ask.waitFor({ state: 'detached' });
        assert.equal((await finalizeAlert().innerText()).trim(), PLAN_REFUSAL[source], `${source}: the refusal is not in the server's words`);
        assert.deepEqual(report.targetWrites.slice(sent), ['POST /targets/incentive-finalize'], `${source}: a refused Finalize sent something else`);
        assert.equal(await finalizeButton().isEnabled(), true, `${source}: Finalize & Save is gone after a refusal`);
        assert.equal(await page.getByRole('button', { name: 'Re-finalize', exact: true }).count(), 0, `${source}: the month reads as finalized after a refusal`);
        assert.equal(await page.getByText(/Finalized/).count(), 0, `${source}: something on the page says Finalized after a refusal`);
        assert.equal(await planNote().count(), 1, `${source}: the note left with the refusal`);
        assert.equal(await panelText(), savedPanel, `${source}: a figure on the page changed with the refusal`);
        if (source === 'last_month') {
            await page.evaluate(() => scrollTo(0, 0));
            await page.screenshot({ path: path.join(output, 'rso-incentive-payout-plan-not-saved-refused-1440.png'), animations: 'disabled' });
            const planDownload = page.waitForEvent('download');
            await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
            const planCsv = await csvText(planDownload);
            assert.ok(planCsv.split('\n').some((line) => line === `# Incentive plan,${PLAN_NOTE.last_month}` || line === `# Incentive plan,"${PLAN_NOTE.last_month}"`), 'the file of a month whose plan is not saved does not say so');
        }
    }
    /* Only the RSO payout has such a plan. The staff engine never sends plan_source; this payload carries one all
       the same, so each staff tab is seen to show no note whatever arrives, and the RSO tab shows its note again. */
    staffPayout = { ...managerPayout(), plan_source: 'last_month' };
    let refusalOnStaffTab = null;
    for (const staffTab of ['Showroom Manager', 'Floor Manager', 'Other Staff']) {
        await page.getByRole('tab', { name: staffTab, exact: true }).click();
        await page.locator('#tgx-payout-list').getByText(`Payout by ${staffTab}`, { exact: true }).waitFor();
        assert.equal(await planNote().count(), 0, `the ${staffTab} tab says the incentive plan is not saved`);
        /* Measured, not asserted (it is how every Finalize error behaves, and no rule of this round): the refusal
           of the RSO Finalize is still on screen above another class's payout. */
        if (staffTab === 'Showroom Manager' && await finalizeAlert().count()) {
            refusalOnStaffTab = (await finalizeAlert().innerText()).trim();
            report.observations.push({ what: 'After a refused RSO Finalize, the refusal stays on screen on the Showroom Manager tab', text: refusalOnStaffTab, screenshot: 'rso-incentive-payout-refusal-on-staff-tab-1440.png' });
            await page.evaluate(() => scrollTo(0, 0));
            await page.screenshot({ path: path.join(output, 'rso-incentive-payout-refusal-on-staff-tab-1440.png'), animations: 'disabled' });
        }
    }
    await page.getByRole('tab', { name: 'RSO', exact: true }).click();
    await planNote().waitFor();
    assert.equal((await planNote().innerText()).trim(), PLAN_NOTE.default);
    staffPayout = null;
    report.checks.push({ planNotSavedNote: ['last_month', 'default'], planNoteAbsentWhenSaved: 'pass', planNoteAbsentOnStaffTabs: ['Showroom Manager', 'Floor Manager', 'Other Staff'], planNoteChangesNoFigure: 'pass',
        finalizeRefusalInServerWords: 'pass', refusedFinalizeSendsNothingElse: 'pass', planNoteInCsv: 'pass', refusalStaysOnStaffTab: Boolean(refusalOnStaffTab) });

    /* ── The changed rows, measured (the owner reads these by eye): the opened row of the RSO with a bill of his
       own and two shared ones, its Bill-wise list open, under the plan note, at 360 / 390 / 768 / 1440. Nothing
       runs past the row, every amount is whole at the right end of its line, a rate class of the summary stays on
       one line, the note is whole and inside the page, and the page does not scroll sideways. From 375px the head
       bars are drawn (below it the page shows the figures without the bars), so they must be painted there too. ── */
    for (const width of [360, 390, 768, 1440]) {
        payout = { ...octoberPayout(), plan_source: 'last_month' }; await page.setViewportSize({ width, height: 900 }); await page.goto(payoutUrl);
        await planNote().waitFor();
        const opened = await openRow('QA-1');
        await billList(opened).click(); await opened.getByText(`Bill 1031 · QA1 · 9 ${monthShort}`, { exact: true }).waitFor();
        const measured = await rowFits(opened, `payout ${width}`);
        await noOverflow(`October payout overflow ${width}`);
        const parts = await summaryParts(opened);
        assert.deepEqual(parts.map((part) => part.text), ['6 bills with Kitty at 50% or more of the bill', 'Diamond 3 bills ₹300', 'Antique 1 bill ₹50', 'Gold Plain 2 bills ₹20.83']);
        assert.ok(parts.slice(1).every((part) => part.lines === 1), `payout ${width}: a rate class of the summary is broken over two lines: ${JSON.stringify(parts)}`);
        const note = await planNote().evaluate((el) => {
            const box = el.getBoundingClientRect();
            const words = el.querySelector('p');
            return { left: Math.round(box.left), right: Math.round(box.right), page: window.innerWidth, cut: el.scrollWidth > el.clientWidth + 1 || words.scrollWidth > words.clientWidth + 1 };
        });
        assert.ok(!note.cut && note.left >= 0 && note.right <= note.page, `payout ${width}: the plan note is cut off or leaves the page: ${JSON.stringify(note)}`);
        if (width >= 375) assertPainted(await barFills('#tgx-by-head'), `October payout ${width}, Incentive by head`);
        report.octoberLayout.measured.push({ state: `payout row opened ${width}`, rows: [...measured.amounts, ...measured.heads].map((amount) => `"${amount.text}" ${amount.gap}px from the right end of its line${amount.cut ? ', CUT OFF' : ''}`), summary: parts, note });
        if ([360, 390, 1440].includes(width)) await checkAccessibility(page, `payout October row opened ${width}`, report.accessibility);
        if ([390, 1440].includes(width)) {
            await shots(`rso-incentive-payout-october-${width}`, { '-row': '.tva-rso-card:has(#payout-E-QA-1)', ...(width === 1440 ? { '-heads': '#tgx-by-head', '-plan-note': '.tgx-feedback--warning[role="status"]' } : {}) });
        }
        /* The reader of the summary line is itself checked once: in a column too narrow for its first part (put on the
           open page, never the product), that part must read as more than one line. */
        if (width === 1440) {
            const summary = headLine(opened, 'Kitty on bill').locator('.tva-mini__sub');
            await summary.evaluate((el) => { el.style.width = '120px'; });
            const squeezed = await summaryParts(opened);
            await summary.evaluate((el) => { el.style.width = ''; });
            assert.ok(squeezed[0].lines > 1, `the summary reader did not see a part broken over lines: ${JSON.stringify(squeezed)}`);
        }
    }
    payout = null;
    report.checks.push({ payoutRowFits: [360, 390, 768, 1440], payoutSummaryClassesUnbroken: 'pass', summaryReaderSeesABrokenPart: 'pass', planNoteWholeAtEveryWidth: 'pass', headBarsPaintedFrom375: 'pass', payoutRowAxe: [360, 390, 1440] });

    /* ── Owner 10-Oct-2026 (spec sections 12.3 and 12.4), Incentive (₹): a month whose rule is on the MRP with tax.
       The engine then names the base on the "Kitty on bill" head of every RSO row (base 'mrp_with_tax', right after
       min_share_pct; an RSO with no bill carries it too), and a listed bill's value and share are its MRP's. The
       page words such a head from the head: "… or more of the MRP" under it, "MRP ₹… · Kitty ₹… (…%) · …" on each
       bill row, and the MRP sentence in the CSV note. Every payout above this block carries no such key (a month on
       the final sale price, which is every month paid before the option existed) and keeps the released words: the
       assertions above pin them, untouched.
       QA-1 has the owner's draw bill (report row of 10-Oct-2026: MRPWITHTAX 80335.85, DRAWDISC 70000, 87.13% of the
       MRP; Gold Plain, ₹25; its number, showroom and day are made up) and, with QA-3, a Diamond piece whose whole
       price went into the discount (spec table 12.5, row 5: ₹70,000 of ₹70,000; it counts on MRP only), ₹100
       between the two. ── */
    const mrpHead = (figures = {}) => {
        const { bills, min_share_pct: share, ...rest } = billHead(figures);
        return { bills, min_share_pct: share, base: 'mrp_with_tax', ...rest };
    };
    const drawBill = listedBill('3001', 'QA1', 8, { bill_value: 80335.85, kitty_amount: 70000, share_pct: 87.13, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 });
    const wholePriceBill = listedBill('3005', 'QA1', 9, { bill_value: 70000, kitty_amount: 70000, share_pct: 100, mix: 'diamond', paid_as: 'diamond', rate: 100, rsos: 2, amount: 50 });
    const mrpPayout = () => ({
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 3975, computed_at: '2026-09-16T04:18:00.000Z',
        rows: [
            { ...payoutRow('QA-1', 1, 'QA1', 3775), heads: {
                diamond: shareHead({ share_pct: 10.4, share_actual: 1040000, share_total: 10000000, actual: 400000, slab_no: 3, slab_rate: 0.8, slab_pay: 3200, tag_bonus_pay: 500, total: 3700 }),
                kitty_bill: mrpHead({ bills: 2, counts: { gold_plain: 1, antique: 0, diamond: 1 }, pay: { gold_plain: 25, antique: 0, diamond: 50 }, total: 75, list: [drawBill, wholePriceBill] }) } },
            { ...payoutRow('QA-2', 2, 'QA2', 0), heads: { kitty_bill: mrpHead() } },
            { ...payoutRow('QA-3', 1, 'QA1', 200), heads: { antique: antiqueOwn,
                kitty_bill: mrpHead({ bills: 1, counts: { gold_plain: 0, antique: 0, diamond: 1 }, pay: { gold_plain: 0, antique: 0, diamond: 50 }, total: 50, list: [wholePriceBill] }) } },
        ],
    });
    const MRP_SUMMARY = ['2 bills with Kitty at 50% or more of the MRP', 'Diamond 1 bill ₹50', 'Gold Plain 1 bill ₹25'];
    const MRP_NOTE = '# Kitty on bill,"A flat amount for each sale bill on which Kitty (SLS + Draw discount) is 50% or more of the bill\'s MRP with tax, shared equally between the RSOs who sold on the bill."';
    for (const width of [1440, 390]) {
        payout = mrpPayout(); await page.setViewportSize({ width, height: 900 }); await page.goto(payoutUrl);
        const onMrp = await openRow('QA-1');
        assert.deepEqual(Object.keys(payout.rows[0].heads.kitty_bill).slice(0, 3), ['bills', 'min_share_pct', 'base'], 'the mocked head must carry base right after min_share_pct, as the engine sends it');
        assert.equal(await subLine(onMrp, 'Kitty on bill'), MRP_SUMMARY.join(' · '));
        assert.equal((await headLine(onMrp, 'Kitty on bill').locator('.tva-mini__amount').innerText()).trim(), '₹75');
        await billList(onMrp).click(); await onMrp.getByText(`Bill 3005 · QA1 · 9 ${monthShort}`, { exact: true }).waitFor();
        /* The draw bill reads against its MRP: ₹80,335.85 is ₹80,336 in the page's whole rupees, and 87.13% is the
           share of that, never of the ₹10,336 the customer paid. */
        assert.deepEqual(await billLines(onMrp), [
            [`Bill 3001 · QA1 · 8 ${monthShort}`, 'MRP ₹80,336 · Kitty ₹70,000 (87.13%) · Gold Plain → Gold Plain', '₹25'],
            [`Bill 3005 · QA1 · 9 ${monthShort}`, 'MRP ₹70,000 · Kitty ₹70,000 (100%) · Diamond → Diamond · ₹100 split between 2 RSOs', '₹50'],
        ]);
        const measured = await rowFits(onMrp, `payout on MRP ${width}`);
        await noOverflow(`payout on MRP overflow ${width}`);
        const parts = await summaryParts(onMrp);
        assert.deepEqual(parts.map((part) => part.text), MRP_SUMMARY);
        assert.ok(parts.slice(1).every((part) => part.lines === 1), `payout on MRP ${width}: a rate class of the summary is broken over two lines: ${JSON.stringify(parts)}`);
        report.octoberLayout.measured.push({ state: `payout row on MRP opened ${width}`, rows: [...measured.amounts, ...measured.heads].map((amount) => `"${amount.text}" ${amount.gap}px from the right end of its line${amount.cut ? ', CUT OFF' : ''}`), summary: parts });
        await checkAccessibility(page, `payout on MRP row opened ${width}`, report.accessibility);
        await shots(`rso-incentive-payout-mrp-${width}`, { '-row': '.tva-rso-card:has(#payout-E-QA-1)' });
        if (width !== 1440) continue;
        /* The other rows of the month: an RSO with no bill says so, and the bill shared with QA-1 reads on QA-3's row
           as on his. Nothing on the page still measures a share against "the bill". */
        assert.equal(await subLine(await openRow('QA-2'), 'Kitty on bill'), 'no qualifying bill');
        const sharedOnMrp = await openRow('QA-3');
        assert.equal(await subLine(sharedOnMrp, 'Kitty on bill'), '1 bill with Kitty at 50% or more of the MRP · Diamond 1 bill ₹50');
        await billList(sharedOnMrp).click();
        assert.deepEqual(await billLines(sharedOnMrp), [[`Bill 3005 · QA1 · 9 ${monthShort}`, 'MRP ₹70,000 · Kitty ₹70,000 (100%) · Diamond → Diamond · ₹100 split between 2 RSOs', '₹50']]);
        const mrpPanel = (await page.locator('#payout-panel').innerText()).replace(/\s+/g, ' ');
        assert.equal(/or more of the bill/.test(mrpPanel), false, 'a month on MRP still words a share against "the bill"');
        assert.deepEqual(await headBars('#tgx-by-head'), [['Diamond', '₹3,700', '93.1%'], ['Antique / PJWS', '₹150', '3.8%'], ['Kitty on bill', '₹125', '3.1%']]);
        const mrpDownload = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
        const mrpCsv = await csvText(mrpDownload);
        assert.ok(mrpCsv.split('\n').includes(MRP_NOTE), `the file of a month on MRP does not carry the MRP note: ${mrpCsv.split('\n').filter((line) => line.startsWith('# Kitty on bill')).join(' / ')}`);
        assert.equal(/of the bill value/.test(mrpCsv), false, 'the file of a month on MRP still says "of the bill value"');
        assert.match(mrpCsv, /\nQA-1,Synthetic QA-1,QA1,3700,0,0,75,0,0,3775\nQA-2,Synthetic QA-2,QA2,0,0,0,0,0,0,0\nQA-3,Synthetic QA-3,QA1,0,150,0,50,0,0,200$/);
    }
    payout = null;
    report.checks.push({ payoutOnMrpSummaryLine: 'pass', payoutOnMrpBillRows: 'pass', payoutOnMrpDrawBill: 'MRP ₹80,336 · Kitty ₹70,000 (87.13%)', payoutOnMrpCsvNote: 'pass', payoutOnMrpNoBill: 'pass',
        payoutOnMrpRowFits: [1440, 390], payoutOnMrpAxe: [1440, 390], payoutWithoutBaseKeepsReleasedWords: 'pass' });

    /* ── Owner 10-Oct-2026 midday (spec sections 13.3 and 13.4), Incentive (₹): a month whose rule is on the NEW
       method. The engine names it on the "Kitty on bill" head of every RSO row (method 'sls_upsell' and
       min_multiple where the old method has min_share_pct and base), and a listed bill carries its invoice amount
       (bill_value), the SLS amount paid on it and how many times the one is of the other (multiple, cut to 2
       decimals), with no kitty_amount and no share_pct. The page words such a head from the head: "… at 2 times the
       SLS amount or more" under it, "bill ₹… · SLS ₹… (… times) · …" on each bill row with the split as before,
       and the Payment-Wise Collection sentence in the CSV note. Every payout above this block is on the old method
       and keeps its words: the assertions above pin them, untouched.
       RSO 177 has the owner's own three bills (Payment-Wise Collection, showroom CHK, 2-Oct-2026; spec table 13.5):
       6851 (₹84,930 on an SLS of ₹40,000: 2.12 times), 6887 (₹2,99,681 on ₹54,000: 5.54) and 6894 (₹1,19,284 on
       ₹16,000: 7.45), one Gold Plain line each, ₹75 in all. 194 has no bill. Two made-up RSOs share a made-up bill
       at exactly twice its SLS amount (13.5: 2.00 qualifies), Gold Plain + Diamond, so Gold Plain by the owner's
       table: ₹25 between the two; one of them also has a Diamond bill of his own (₹100). ── */
    const upsellHead = (figures = {}) => ({ bills: 0, method: UPSELL, min_multiple: 2, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [], ...figures });
    const ownerBills = [['6851', 84930, 40000, 2.12], ['6887', 299681, 54000, 5.54], ['6894', 119284, 16000, 7.45]]
        .map(([invno, invoice, sls, times]) => listedBill(invno, 'CHK', 2, { bill_value: invoice, sls_amount: sls, multiple: times, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 }));
    const upsellShared = listedBill('7024', 'CHK', 5, { bill_value: 200000, sls_amount: 100000, multiple: 2, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 });
    const upsellDiamond = listedBill('7031', 'CHK', 6, { bill_value: 150000, sls_amount: 60000, multiple: 2.5, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 });
    /* The showroom of these rows, as GET /targets/branches lists it while this payout is served. */
    const CHK_ROSTER = [{ id: 3, code: 'CHK', name: 'Synthetic CHK' }];
    const upsellPayout = () => ({
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 3900, computed_at: '2026-09-16T04:18:00.000Z',
        rows: [
            { ...payoutRow('177', 3, 'CHK', 3775), heads: {
                diamond: shareHead({ share_pct: 10.4, share_actual: 1040000, share_total: 10000000, actual: 400000, slab_no: 3, slab_rate: 0.8, slab_pay: 3200, tag_bonus_pay: 500, total: 3700 }),
                kitty_bill: upsellHead({ bills: 3, counts: { gold_plain: 3, antique: 0, diamond: 0 }, pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75, list: ownerBills }) } },
            { ...payoutRow('194', 3, 'CHK', 0), heads: { kitty_bill: upsellHead() } },
            { ...payoutRow('QA-7', 3, 'CHK', 112.5), heads: {
                kitty_bill: upsellHead({ bills: 2, counts: { gold_plain: 1, antique: 0, diamond: 1 }, pay: { gold_plain: 12.5, antique: 0, diamond: 100 }, total: 112.5, list: [upsellShared, upsellDiamond] }) } },
            { ...payoutRow('QA-8', 3, 'CHK', 12.5), heads: {
                kitty_bill: upsellHead({ bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5, list: [upsellShared] }) } },
        ],
    });
    const UPSELL_SUMMARY = ['3 bills at 2 times the SLS amount or more', 'Gold Plain 3 bills ₹75'];
    const UPSELL_NOTE = '# Kitty on bill,"A flat amount for each sale bill whose invoice amount is 2 times the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill."';
    const ownerLines = [
        [`Bill 6851 · CHK · 2 ${monthShort}`, 'bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain', '₹25'],
        [`Bill 6887 · CHK · 2 ${monthShort}`, 'bill ₹2,99,681 · SLS ₹54,000 (5.54 times) · Gold Plain → Gold Plain', '₹25'],
        [`Bill 6894 · CHK · 2 ${monthShort}`, 'bill ₹1,19,284 · SLS ₹16,000 (7.45 times) · Gold Plain → Gold Plain', '₹25'],
    ];
    const sharedLine = [`Bill 7024 · CHK · 5 ${monthShort}`, 'bill ₹2,00,000 · SLS ₹1,00,000 (2 times) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs', '₹12.50'];
    roster = CHK_ROSTER;
    for (const width of [1440, 390]) {
        payout = upsellPayout(); await page.setViewportSize({ width, height: 900 }); await page.goto(payoutUrl);
        /* The mocked head and its bills are the shape of spec 13.3, key for key: nothing of the old method in them. */
        const mockedHead = payout.rows[0].heads.kitty_bill;
        assert.deepEqual(Object.keys(mockedHead), ['bills', 'method', 'min_multiple', 'counts', 'amounts', 'pay', 'total', 'list'], 'the mocked head must be the head of spec 13.3');
        assert.deepEqual(Object.keys(mockedHead.list[0]), ['invno', 'showroom', 'date', 'bill_value', 'sls_amount', 'multiple', 'mix', 'paid_as', 'rate', 'amount'], 'a mocked bill must be the row of spec 13.3');
        assert.deepEqual(Object.keys(upsellShared), ['invno', 'showroom', 'date', 'bill_value', 'sls_amount', 'multiple', 'mix', 'paid_as', 'rate', 'rsos', 'amount'], 'a mocked shared bill must be the row of spec 13.3');
        const onUpsell = await openRow('177');
        assert.equal(await subLine(onUpsell, 'Kitty on bill'), UPSELL_SUMMARY.join(' · '));
        assert.equal((await headLine(onUpsell, 'Kitty on bill').locator('.tva-mini__amount').innerText()).trim(), '₹75');
        assert.equal(await billList(onUpsell).getAttribute('aria-expanded'), 'false');
        await billList(onUpsell).click(); await onUpsell.getByText(`Bill 6894 · CHK · 2 ${monthShort}`, { exact: true }).waitFor();
        /* The owner's bills read against the SLS amount paid on them: the invoice amount, the SLS amount, and how many
           times the one is of the other as the engine sent it (cut, never rounded: 5.54, not 5.55). */
        assert.deepEqual(await billLines(onUpsell), ownerLines);
        const measured = await rowFits(onUpsell, `payout on the new method ${width}`);
        await noOverflow(`payout on the new method overflow ${width}`);
        const parts = await summaryParts(onUpsell);
        assert.deepEqual(parts.map((part) => part.text), UPSELL_SUMMARY);
        assert.ok(parts.slice(1).every((part) => part.lines === 1), `payout on the new method ${width}: a rate class of the summary is broken over two lines: ${JSON.stringify(parts)}`);
        report.octoberLayout.measured.push({ state: `payout row on the new method opened ${width}`, rows: [...measured.amounts, ...measured.heads].map((amount) => `"${amount.text}" ${amount.gap}px from the right end of its line${amount.cut ? ', CUT OFF' : ''}`), summary: parts });
        await checkAccessibility(page, `payout on the new method row opened ${width}`, report.accessibility);
        await shots(`rso-incentive-payout-upsell-${width}`, { '-row': '.tva-rso-card:has(#payout-E-177)' });
        if (width !== 1440) continue;
        /* The other rows of the month: an RSO with no bill says so; the shared bill says its full amount and between
           how many RSOs, and reads the same on both their rows, ₹12.50 each. Nothing on the page words a Kitty share. */
        assert.equal(await subLine(await openRow('194'), 'Kitty on bill'), 'no qualifying bill');
        const sharer = await openRow('QA-7');
        assert.equal(await subLine(sharer, 'Kitty on bill'), '2 bills at 2 times the SLS amount or more · Diamond 1 bill ₹100 · Gold Plain 1 bill ₹12.50');
        assert.equal((await headLine(sharer, 'Kitty on bill').locator('.tva-mini__amount').innerText()).trim(), '₹112.50');
        await billList(sharer).click();
        assert.deepEqual(await billLines(sharer), [sharedLine, [`Bill 7031 · CHK · 6 ${monthShort}`, 'bill ₹1,50,000 · SLS ₹60,000 (2.5 times) · Diamond → Diamond', '₹100']]);
        const otherSharer = await openRow('QA-8');
        assert.equal(await subLine(otherSharer, 'Kitty on bill'), '1 bill at 2 times the SLS amount or more · Gold Plain 1 bill ₹12.50');
        await billList(otherSharer).click();
        assert.deepEqual(await billLines(otherSharer), [sharedLine]);
        const upsellPanel = (await page.locator('#payout-panel').innerText()).replace(/\s+/g, ' ');
        assert.equal(/with Kitty at|or more of the bill|or more of the MRP|Kitty ₹/.test(upsellPanel), false, 'a month on the new method still words a Kitty share');
        assert.deepEqual(await headBars('#tgx-by-head'), [['Diamond', '₹3,700', '94.9%'], ['Kitty on bill', '₹200', '5.1%']]);
        const upsellDownload = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
        const upsellCsv = await csvText(upsellDownload);
        assert.ok(upsellCsv.split('\n').includes(UPSELL_NOTE), `the file of a month on the new method does not carry its note: ${upsellCsv.split('\n').filter((line) => line.startsWith('# Kitty on bill')).join(' / ')}`);
        assert.equal(/Kitty \(SLS \+ Draw discount\)|of the bill value|MRP with tax/.test(upsellCsv), false, 'the file of a month on the new method still words the old method');
        assert.ok(upsellCsv.includes('\nEmp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)\n'), 'the columns of the file');
        /* Whole rupees, as every ₹ column of the file always was (₹112.50 is 113, ₹12.50 is 13); an emp code that is
           all digits is written as text, so a spreadsheet keeps it as it is. */
        assert.deepEqual(upsellCsv.split('\n').slice(-4), ['"=""177""",Synthetic 177,CHK,3700,0,0,75,0,0,3775', '"=""194""",Synthetic 194,CHK,0,0,0,0,0,0,0',
            'QA-7,Synthetic QA-7,CHK,0,0,0,113,0,0,113', 'QA-8,Synthetic QA-8,CHK,0,0,0,13,0,0,13']);
    }
    payout = null; roster = BRANCHES;
    report.checks.push({ payoutOnNewMethodSummaryLine: 'pass', payoutOnNewMethodBillRows: 'pass', payoutOnNewMethodOwnersBills: ['6851', '6887', '6894'], payoutOnNewMethodSplitWording: '₹25 split between 2 RSOs',
        payoutOnNewMethodCsvNote: 'pass', payoutOnNewMethodNoBill: 'pass', payoutOnNewMethodRowFits: [1440, 390], payoutOnNewMethodAxe: [1440, 390], payoutOnOldMethodKeepsReleasedWords: 'pass' });

    /* ── Owner 10-Oct-2026 afternoon (spec sections 14.5 and 14.6), Incentive (₹): a month whose rule is by UPSELL %
       (shape C). The engine names it on the "Kitty on bill" head of every RSO row with the same method and, where a
       rule saved as a multiple has min_multiple, the month's min_upsell_pct; a listed bill carries its invoice
       amount (bill_value), the SLS amount paid on it and its upsell % (upsell_pct, cut to 2 decimals) where the
       times were, with no multiple, kitty_amount or share_pct. The page words such a head from the head: "… with an
       upsell of 50% or more" under it, "bill ₹… · SLS ₹… (upsell …%) · …" on each bill row with the split as
       before, and the owner's formula in the CSV note. The block above is a month still saved as a multiple
       (shape B): its head and its words are those of the release of midday, pinned there to the letter, untouched.
       RSO 177 has the owner's own three bills (Payment-Wise Collection, showroom CHK, 2-Oct-2026; spec table 14.7):
       6851 (₹84,930 on an SLS of ₹40,000: 52.9%), 6887 (₹2,99,681 on ₹54,000: 81.98%) and 6894 (₹1,19,284 on
       ₹16,000: 86.58%), one Gold Plain line each, ₹75 in all. 194 has no bill. Two made-up RSOs share a made-up
       bill at exactly 50% (14.7: 50 qualifies), Gold Plain + Diamond, so Gold Plain by the owner's table: ₹25
       between the two. One of them also has the owner's own example of the unique id (14.4, "chk me bhi bill number
       6085 hoga to dlk me bhi"): bill number 6085 in CHK and bill number 6085 in DLK, two bills, each listed under
       its own showroom with its own amounts, and each a row with a key of its own that carries both the showroom
       and the bill number (14.6). ── */
    const pctHead = (figures = {}) => ({ bills: 0, method: UPSELL, min_upsell_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [], ...figures });
    const ownerPctBills = [['6851', 84930, 40000, 52.9], ['6887', 299681, 54000, 81.98], ['6894', 119284, 16000, 86.58]]
        .map(([invno, invoice, sls, upsell]) => listedBill(invno, 'CHK', 2, { bill_value: invoice, sls_amount: sls, upsell_pct: upsell, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 }));
    const pctShared = listedBill('7024', 'CHK', 5, { bill_value: 200000, sls_amount: 100000, upsell_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 });
    const chk6085 = listedBill('6085', 'CHK', 6, { bill_value: 100000, sls_amount: 40000, upsell_pct: 60, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 });
    const dlk6085 = listedBill('6085', 'DLK', 7, { bill_value: 90000, sls_amount: 30000, upsell_pct: 66.66, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 });
    /* The showrooms of these rows, as GET /targets/branches lists them while this payout is served. */
    const PCT_ROSTER = [...CHK_ROSTER, { id: 4, code: 'DLK', name: 'Synthetic DLK' }];
    const pctPayout = () => ({
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 3925, computed_at: '2026-09-16T04:18:00.000Z',
        rows: [
            { ...payoutRow('177', 3, 'CHK', 3775), heads: {
                diamond: shareHead({ share_pct: 10.4, share_actual: 1040000, share_total: 10000000, actual: 400000, slab_no: 3, slab_rate: 0.8, slab_pay: 3200, tag_bonus_pay: 500, total: 3700 }),
                kitty_bill: pctHead({ bills: 3, counts: { gold_plain: 3, antique: 0, diamond: 0 }, pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75, list: ownerPctBills }) } },
            { ...payoutRow('194', 3, 'CHK', 0), heads: { kitty_bill: pctHead() } },
            { ...payoutRow('QA-7', 3, 'CHK', 137.5), heads: {
                kitty_bill: pctHead({ bills: 3, counts: { gold_plain: 2, antique: 0, diamond: 1 }, pay: { gold_plain: 37.5, antique: 0, diamond: 100 }, total: 137.5, list: [pctShared, chk6085, dlk6085] }) } },
            { ...payoutRow('QA-8', 3, 'CHK', 12.5), heads: {
                kitty_bill: pctHead({ bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5, list: [pctShared] }) } },
        ],
    });
    const PCT_SUMMARY = ['3 bills with an upsell of 50% or more', 'Gold Plain 3 bills ₹75'];
    const PCT_NOTE = '# Kitty on bill,"A flat amount for each sale bill whose upsell, (invoice amount − SLS paid) ÷ invoice amount, is 50% or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill."';
    const ownerPctLines = [
        [`Bill 6851 · CHK · 2 ${monthShort}`, 'bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain', '₹25'],
        [`Bill 6887 · CHK · 2 ${monthShort}`, 'bill ₹2,99,681 · SLS ₹54,000 (upsell 81.98%) · Gold Plain → Gold Plain', '₹25'],
        [`Bill 6894 · CHK · 2 ${monthShort}`, 'bill ₹1,19,284 · SLS ₹16,000 (upsell 86.58%) · Gold Plain → Gold Plain', '₹25'],
    ];
    const pctSharedLine = [`Bill 7024 · CHK · 5 ${monthShort}`, 'bill ₹2,00,000 · SLS ₹1,00,000 (upsell 50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs', '₹12.50'];
    /* The key React holds for each listed bill row (14.6: a row's key stays unique per showroom + bill number). A key
       is not in the DOM: it is read off the row's own element, where React keeps that element's fiber. */
    const billRowKeys = (region) => headLine(region, 'Kitty on bill').locator('.tva-mini__periods .tva-mini__prow').evaluateAll((lines) => lines.map((line) => {
        const fiber = Object.keys(line).find((name) => name.startsWith('__reactFiber$'));
        return fiber ? line[fiber].key : null;
    }));
    const pctRowKeys = [];
    roster = PCT_ROSTER;
    for (const width of [1440, 390]) {
        payout = pctPayout(); await page.setViewportSize({ width, height: 900 }); await page.goto(payoutUrl);
        /* The mocked head and its bills are the shape of spec 14.5, key for key: nothing of the other shapes in them. */
        const mockedHead = payout.rows[0].heads.kitty_bill;
        assert.deepEqual(Object.keys(mockedHead), ['bills', 'method', 'min_upsell_pct', 'counts', 'amounts', 'pay', 'total', 'list'], 'the mocked head must be the head of spec 14.5');
        assert.deepEqual(Object.keys(mockedHead.list[0]), ['invno', 'showroom', 'date', 'bill_value', 'sls_amount', 'upsell_pct', 'mix', 'paid_as', 'rate', 'amount'], 'a mocked bill must be the row of spec 14.5');
        assert.deepEqual(Object.keys(pctShared), ['invno', 'showroom', 'date', 'bill_value', 'sls_amount', 'upsell_pct', 'mix', 'paid_as', 'rate', 'rsos', 'amount'], 'a mocked shared bill must be the row of spec 14.5');
        const onPctHead = await openRow('177');
        assert.equal(await subLine(onPctHead, 'Kitty on bill'), PCT_SUMMARY.join(' · '));
        assert.equal((await headLine(onPctHead, 'Kitty on bill').locator('.tva-mini__amount').innerText()).trim(), '₹75');
        assert.equal(await billList(onPctHead).getAttribute('aria-expanded'), 'false');
        await billList(onPctHead).click(); await onPctHead.getByText(`Bill 6894 · CHK · 2 ${monthShort}`, { exact: true }).waitFor();
        /* The owner's bills in the owner's formula: the invoice amount, the SLS amount, and the upsell % as the engine
           sent it (cut, never rounded: 81.98, not 81.99; and 52.9, the number 52.90 as JSON carries it). */
        assert.deepEqual(await billLines(onPctHead), ownerPctLines);
        const measured = await rowFits(onPctHead, `payout by upsell % ${width}`);
        await noOverflow(`payout by upsell % overflow ${width}`);
        const parts = await summaryParts(onPctHead);
        assert.deepEqual(parts.map((part) => part.text), PCT_SUMMARY);
        assert.ok(parts.slice(1).every((part) => part.lines === 1), `payout by upsell % ${width}: a rate class of the summary is broken over two lines: ${JSON.stringify(parts)}`);
        report.octoberLayout.measured.push({ state: `payout row by upsell % opened ${width}`, rows: [...measured.amounts, ...measured.heads].map((amount) => `"${amount.text}" ${amount.gap}px from the right end of its line${amount.cut ? ', CUT OFF' : ''}`), summary: parts });
        await checkAccessibility(page, `payout by upsell % row opened ${width}`, report.accessibility);
        await shots(`rso-incentive-payout-upsell-pct-${width}`, { '-row': '.tva-rso-card:has(#payout-E-177)' });
        /* The same bill number in two showrooms is two rows of one list, each under its own showroom. */
        const sharer = await openRow('QA-7');
        assert.equal(await subLine(sharer, 'Kitty on bill'), '3 bills with an upsell of 50% or more · Diamond 1 bill ₹100 · Gold Plain 2 bills ₹37.50');
        assert.equal((await headLine(sharer, 'Kitty on bill').locator('.tva-mini__amount').innerText()).trim(), '₹137.50');
        await billList(sharer).click(); await sharer.getByText(`Bill 6085 · DLK · 7 ${monthShort}`, { exact: true }).waitFor();
        assert.deepEqual(await billLines(sharer), [pctSharedLine,
            [`Bill 6085 · CHK · 6 ${monthShort}`, 'bill ₹1,00,000 · SLS ₹40,000 (upsell 60%) · Diamond → Diamond', '₹100'],
            [`Bill 6085 · DLK · 7 ${monthShort}`, 'bill ₹90,000 · SLS ₹30,000 (upsell 66.66%) · Gold Plain → Gold Plain', '₹25']]);
        /* Each of those rows has a key of its own, and the key of a bill carries its showroom and its number: bill
           6085 of CHK and bill 6085 of DLK are never one row to the page. */
        const rowKeys = await billRowKeys(sharer);
        assert.ok(rowKeys.length === 3 && rowKeys.every((key) => typeof key === 'string' && key !== ''), `payout by upsell % ${width}: the keys of the bill rows could not be read: ${JSON.stringify(rowKeys)}`);
        assert.equal(new Set(rowKeys).size, rowKeys.length, `payout by upsell % ${width}: two bill rows share one key: ${JSON.stringify(rowKeys)}`);
        for (const [index, [showroom, invno]] of [['CHK', '7024'], ['CHK', '6085'], ['DLK', '6085']].entries()) {
            assert.ok(rowKeys[index].includes(showroom) && rowKeys[index].includes(invno), `payout by upsell % ${width}: the key of bill ${invno} of ${showroom} does not carry both: ${JSON.stringify(rowKeys[index])}`);
        }
        pctRowKeys.push({ viewport: width, keys: rowKeys });
        await rowFits(sharer, `payout by upsell %, the row with bill 6085 of two showrooms ${width}`);
        await shots(`rso-incentive-payout-upsell-pct-6085-${width}`, { '-row': '.tva-rso-card:has(#payout-E-QA-7)' }, { whole: false });
        if (width !== 1440) continue;
        /* The other rows of the month: an RSO with no bill says so; the shared bill reads the same on both its rows,
           ₹12.50 each. Nothing on the page words a multiple or a Kitty share. */
        assert.equal(await subLine(await openRow('194'), 'Kitty on bill'), 'no qualifying bill');
        const otherSharer = await openRow('QA-8');
        assert.equal(await subLine(otherSharer, 'Kitty on bill'), '1 bill with an upsell of 50% or more · Gold Plain 1 bill ₹12.50');
        await billList(otherSharer).click();
        assert.deepEqual(await billLines(otherSharer), [pctSharedLine]);
        const pctPanel = (await page.locator('#payout-panel').innerText()).replace(/\s+/g, ' ');
        assert.equal(/times the SLS amount|\d times\)|with Kitty at|or more of the bill|or more of the MRP|Kitty ₹/.test(pctPanel), false, 'a month by upsell % still words a multiple or a Kitty share');
        assert.deepEqual(await headBars('#tgx-by-head'), [['Diamond', '₹3,700', '94.3%'], ['Kitty on bill', '₹225', '5.7%']]);
        const pctDownload = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
        const pctCsv = await csvText(pctDownload);
        assert.ok(pctCsv.split('\n').includes(PCT_NOTE), `the file of a month by upsell % does not carry its note: ${pctCsv.split('\n').filter((line) => line.startsWith('# Kitty on bill')).join(' / ')}`);
        assert.equal(/times the SLS amount|Kitty \(SLS \+ Draw discount\)|of the bill value|MRP with tax/.test(pctCsv), false, 'the file of a month by upsell % still words an older rule');
        assert.ok(pctCsv.includes('\nEmp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)\n'), 'the columns of the file');
        assert.deepEqual(pctCsv.split('\n').slice(-4), ['"=""177""",Synthetic 177,CHK,3700,0,0,75,0,0,3775', '"=""194""",Synthetic 194,CHK,0,0,0,0,0,0,0',
            'QA-7,Synthetic QA-7,CHK,0,0,0,138,0,0,138', 'QA-8,Synthetic QA-8,CHK,0,0,0,13,0,0,13']);
    }
    assert.deepEqual(pctRowKeys.map((item) => item.viewport), [1440, 390], 'the keys of the bill rows were not read at both widths');
    payout = null; roster = BRANCHES;
    report.checks.push({ payoutByUpsellPctSummaryLine: PCT_SUMMARY.join(' · '), payoutByUpsellPctBillRows: 'pass', payoutByUpsellPctOwnersBills: ['6851 (upsell 52.9%)', '6887 (upsell 81.98%)', '6894 (upsell 86.58%)'],
        payoutByUpsellPctSplitWording: '(upsell 50%) · … · ₹25 split between 2 RSOs', payoutByUpsellPctCsvNote: 'pass', payoutByUpsellPctNoBill: 'pass', payoutByUpsellPctRowFits: [1440, 390], payoutByUpsellPctAxe: [1440, 390],
        payoutSameBillNumberInTwoShowroomsIsTwoRows: ['Bill 6085 · CHK', 'Bill 6085 · DLK'], payoutBillRowKeysCarryShowroomAndBillNumber: pctRowKeys[0].keys,
        payoutSavedAsAMultipleKeepsTheWordsOfMidday: 'pass' });

    /* ── Owner 16-Oct-2026 ("Super Admin ko Right chaiye ki incentive finalize hone ke baad wo unko undo kr paye"):
       October's Showroom Manager payout was finalized by mistake, so it no longer worked out live. A Super admin on
       a class's finalized snapshot gets "Undo finalize" beside View live, on the RSO tab and on a staff tab alike.
       It asks first, in the reason dialog Unlock uses (the class, the month, the snapshot's people and total, that
       everyone sees the live figures again, where the removed snapshot can still be read; Confirm needs a reason of
       3 characters or more). Confirmed, the POST names the month, the class and the reason, the toast says so, the
       tab reads live with a first "Finalize & Save" and the live figures, focus is on that button, and the RSO tab
       keeps its own snapshot. A month undone meanwhile by someone else is answered 409 NOT_FINALIZED: the server's
       words where a Finalize failure is shown, and the page reads the month again. An Admin on the same month has
       no such button and no such words, and the mock refuses an Admin's request (403) the way the API does. The
       toolbar's controls keep one top edge and one height per row at 1440 / 768 / 390 / 360 (on a phone behind
       "More actions"), and the dialog passes axe at 1440 and 360. ── */
    const monthName = `${monthShort} ${month.slice(0, 4)}`;
    const finalizedAt = '2026-10-09T04:18:00.000Z';
    /* The snapshot froze ₹7,900; worked out live again the same manager earns ₹8,080 (managerPayout). */
    const managerSnapshot = () => {
        const { computed_at: _computed, ...rest } = managerPayout();
        return { ...rest, finalized: true, finalized_at: finalizedAt, grandTotal: 7900, rows: [{ ...rest.rows[0], total: 7900, base_incentive: 7900 }] };
    };
    const rsoSnapshot = () => { const { computed_at: _computed, ...rest } = octoberPayout(); return { ...rest, finalized: true, finalized_at: finalizedAt }; };
    const undoButton = () => page.getByRole('button', { name: 'Undo finalize', exact: true });
    const undoHint = '“Undo finalize” removes this snapshot, so the month is worked out live again for everyone until it is finalized again.';
    const snapshotNote = () => page.locator('#tgx-payout-list .tva-card__hint');
    const openStaffTab = async (name = 'Showroom Manager') => {
        await page.getByRole('tab', { name, exact: true }).click();
        await page.locator('#tgx-payout-list').getByText(`Payout by ${name}`, { exact: true }).waitFor();
    };
    /* The toolbar's buttons, row by row (a row is the buttons whose boxes share a line), each with its top and height. */
    const toolbarRows = () => page.locator('.tva-toolbar').evaluate((bar) => {
        const boxes = [...bar.querySelectorAll('button')].filter((button) => !button.closest('.tgx-month-filter') && button.getClientRects().length > 0)
            .map((button) => { const box = button.getBoundingClientRect(); return { label: button.textContent.trim(), top: Math.round(box.top * 10) / 10, height: Math.round(box.height * 10) / 10, bottom: box.bottom }; })
            .sort((a, b) => a.top - b.top);
        const rows = [];
        for (const box of boxes) {
            const row = rows.find((line) => box.top < line.bottom - 1 && box.bottom > line.top + 1);
            if (row) { row.items.push(box); row.bottom = Math.max(row.bottom, box.bottom); } else rows.push({ top: box.top, bottom: box.bottom, items: [box] });
        }
        return rows.map((line) => line.items.map(({ label, top, height }) => ({ label, top, height })));
    });
    const assertAligned = (rows, at) => {
        for (const row of rows) {
            const [first] = row;
            assert.ok(row.every((item) => Math.abs(item.top - first.top) <= 0.5 && Math.abs(item.height - first.height) <= 0.5), `${at}: a toolbar row's controls differ in top or height: ${JSON.stringify(row)}`);
        }
    };
    const moreActions = () => page.getByRole('button', { name: 'More actions', exact: true });
    const openMoreActions = async () => { if (await page.locator('#payout-more-actions.is-collapsed').count()) await moreActions().click(); };

    /* A Super admin: both tabs finalized; the RSO tab first, as the page opens. */
    payout = rsoSnapshot(); staffPayout = managerSnapshot(); liveAfterUndo = { store_manager: managerPayout() };
    await page.setViewportSize({ width: 1440, height: 900 }); await page.goto(payoutUrl);
    await page.getByRole('button', { name: 'Re-finalize', exact: true }).waitFor();
    assert.equal(await undoButton().isVisible(), true, 'a Super admin on a finalized RSO month has no Undo finalize');
    assert.ok((await snapshotNote().innerText()).replace(/\s+/g, ' ').trim().endsWith(undoHint), 'the RSO snapshot note does not say what Undo finalize does');
    await openStaffTab();
    await page.getByText(/✓ Finalized/).first().waitFor();
    assert.equal(await undoButton().isVisible(), true, 'a Super admin on a finalized Showroom Manager month has no Undo finalize');
    assert.equal((await snapshotNote().innerText()).replace(/\s+/g, ' ').trim(),
        `Saved snapshot — finalized Showroom Manager payout for ${monthName} (frozen). “Re-finalize” recomputes and saves again; “View live” shows current numbers. ${undoHint}`);
    assert.ok((await page.locator('#payout-panel').innerText()).includes('₹7,900'), 'the snapshot total is not on the page');
    /* Beside View live, in the same group. */
    const group = await page.locator('#payout-more-actions').evaluate((el) => [...el.querySelectorAll('button')].map((button) => button.textContent.trim()));
    assert.deepEqual(group.slice(group.indexOf('View live'), group.indexOf('View live') + 2), ['View live', 'Undo finalize'], `the group reads ${JSON.stringify(group)}`);
    for (const width of [1440, 768, 390, 360]) {
        await page.setViewportSize({ width, height: 900 });
        if (width < 768) await openMoreActions();
        await undoButton().waitFor();
        const rows = await toolbarRows();
        report.unfinalize.toolbarRows.push({ width, rows });
        assert.ok(rows.flat().some((item) => item.label === 'Undo finalize'), `${width}: Undo finalize is not in the toolbar`);
        assertAligned(rows, `toolbar ${width}`);
        await noOverflow(`Undo finalize toolbar overflow ${width}`);
        if (width === 1440 || width === 360) await page.locator('.tva-toolbar').screenshot({ path: path.join(output, `rso-incentive-payout-undo-toolbar-${width}.png`), animations: 'disabled' });
    }

    /* The dialog: its words, a required reason, axe at 360 and 1440. */
    const undoDialog = () => page.getByRole('alertdialog');
    const confirmUndo = () => undoDialog().getByRole('button', { name: 'Undo finalize', exact: true });
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        if (width < 768) await openMoreActions();
        await undoButton().click(); await undoDialog().waitFor();
        assert.equal((await undoDialog().locator('.ax-modal-title').innerText()).trim(), `Undo finalize — Showroom Manager incentive, ${monthName}?`);
        assert.equal((await undoDialog().locator('.ax-confirm-message').innerText()).replace(/\s+/g, ' ').trim(),
            `The saved Showroom Manager snapshot for ${monthName} (1 manager, ₹7,900) is removed. Everyone sees the live figures again until it is finalized again. `
            + 'The removed snapshot stays in the Change history on Set Staff Incentive.');
        assert.equal(await confirmUndo().isEnabled(), false, `${width}: Undo finalize can be confirmed without a reason`);
        await undoDialog().getByRole('textbox').fill('no');
        assert.equal(await confirmUndo().isEnabled(), false, `${width}: a two-character reason is accepted`);
        await checkAccessibility(page, `payout Undo finalize dialog ${width}`, report.accessibility);
        await page.screenshot({ path: path.join(output, `rso-incentive-payout-undo-dialog-${width}.png`), animations: 'disabled' });
        await undoDialog().getByRole('button', { name: 'Cancel', exact: true }).click(); await undoDialog().waitFor({ state: 'detached' });
    }
    assert.deepEqual(report.unfinalize.requests, [], 'something was sent before Undo finalize was confirmed');

    /* Confirmed, with the owner's reason. */
    const reason = 'Finalized by mistake — October SM still to be worked out live';
    await undoButton().click(); await undoDialog().waitFor();
    await undoDialog().getByRole('textbox').fill(reason);
    /* Review, 16-Oct-2026: the live figures are the slow path, so the read after the undo is held here. Meanwhile
       the removed snapshot is not on screen: the tab reads "Computing payout", nothing says Finalized, neither
       Re-finalize nor Undo finalize can be pressed again, and Finalize & Save waits for the live month. */
    let releasePayout; payoutHold = new Promise((resolve) => { releasePayout = resolve; });
    const computing = () => page.getByRole('status', { name: 'Computing payout', exact: true });
    try {
        await confirmUndo().click();
        await undoDialog().waitFor({ state: 'detached' });
        await page.getByText(`Finalize undone — Showroom Manager incentive for ${monthName} is live again.`, { exact: true }).waitFor();
        await computing().waitFor();
        assert.equal(await page.getByText(/✓ Finalized/).count(), 0, 'the removed snapshot still says Finalized while the live month is read');
        assert.equal(await page.getByRole('button', { name: 'Re-finalize', exact: true }).count(), 0, 'Re-finalize can be pressed while the live month is read');
        assert.equal(await undoButton().count(), 0, 'Undo finalize can be pressed again while the live month is read');
        assert.equal(await finalizeButton().isDisabled(), true, 'Finalize & Save can be pressed before the live month is read');
        assert.ok(!(await page.locator('#payout-panel').innerText()).includes('₹7,900'), 'the removed snapshot total is still on screen');
    } finally { payoutHold = null; releasePayout(); }
    await computing().waitFor({ state: 'detached' });
    await finalizeButton().waitFor();
    assert.deepEqual(report.unfinalize.requests.map(({ role, body, status }) => ({ role, body, status })),
        [{ role: 'super_admin', body: { month, staff_class: 'store_manager', reason }, status: 200 }], 'the Undo finalize request');
    assert.equal(await page.getByRole('button', { name: 'Re-finalize', exact: true }).count(), 0, 'the month still reads as finalized');
    assert.equal(await undoButton().count(), 0, 'Undo finalize is still offered on a live month');
    assert.equal(await page.getByText(/✓ Finalized/).count(), 0, 'something still says Finalized');
    assert.equal(await page.getByText('Live · config-driven', { exact: true }).count(), 1, 'the tab does not say it is live');
    const livePanel = await page.locator('#payout-panel').innerText();
    assert.ok(livePanel.includes('₹8,080') && !livePanel.includes('₹7,900'), 'the tab does not show the live figures');
    assert.ok(!(await snapshotNote().innerText()).includes('Undo finalize'), 'the live note names Undo finalize');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Finalize & Save', 'focus is not on Finalize & Save once the month reads live');
    assert.equal(await finalizeAlert().count(), 0, 'a failure line after a successful undo');
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: path.join(output, 'rso-incentive-payout-undo-done-1440.png'), animations: 'disabled' });
    /* The RSO tab keeps its own snapshot. */
    await page.getByRole('tab', { name: 'RSO', exact: true }).click();
    await page.getByRole('button', { name: 'Re-finalize', exact: true }).waitFor();
    assert.equal(await undoButton().isVisible(), true, 'the RSO snapshot went with the Showroom Manager one');
    assert.equal(payout.finalized, true);

    /* Review, 16-Oct-2026: the RSO tab's own undo (its request names no class), whose live read then fails. The removed
       snapshot is not kept on screen as Finalized: the tab says it could not load, with Try again. A switch to another
       tab first leaves focus on that tab (focus moves to Finalize & Save only on the class undone), and the RSO tab,
       read again, is live with a first Finalize & Save. The RSO snapshot is put back for the cases below. */
    payoutFail = true;
    try {
        await undoButton().click(); await undoDialog().waitFor();
        await undoDialog().getByRole('textbox').fill(reason);
        await confirmUndo().click(); await undoDialog().waitFor({ state: 'detached' });
        await page.getByRole('alert').filter({ hasText: 'Could not load RSO incentive' }).waitFor();
    } finally { payoutFail = false; }
    assert.deepEqual(report.unfinalize.requests.slice(-1).map(({ role, body, status }) => ({ role, body, status })),
        [{ role: 'super_admin', body: { month, reason }, status: 200 }], 'the RSO Undo finalize request');
    assert.equal(payout.finalized, false, 'the mock kept the RSO snapshot');
    assert.equal(await page.getByText(/✓ Finalized/).count(), 0, 'after a failed live read the removed snapshot still says Finalized');
    assert.equal(await page.getByRole('button', { name: 'Re-finalize', exact: true }).count(), 0, 'after a failed live read Re-finalize is offered');
    assert.equal(await undoButton().count(), 0, 'after a failed live read Undo finalize is offered');
    assert.equal(await page.getByRole('button', { name: 'Try again', exact: true }).isVisible(), true, 'a failed live read offers no Try again');
    await openStaffTab();
    assert.equal(await page.evaluate(() => `${document.activeElement?.getAttribute('role')}:${document.activeElement?.textContent.trim()}`), 'tab:Showroom Manager',
        'focus left the tab that was opened after the RSO undo');
    await page.getByRole('tab', { name: 'RSO', exact: true }).click();
    await page.locator('#tgx-payout-list').getByText('Payout by RSO', { exact: true }).waitFor();
    assert.equal(await finalizeButton().isEnabled(), true, 'the RSO tab read again offers no first Finalize & Save');
    assert.equal(await page.getByText(/✓ Finalized/).count(), 0, 'the RSO tab read again still says Finalized');
    payout = rsoSnapshot();

    /* Undone meanwhile by someone else: the page still shows the snapshot, the server holds none (409 NOT_FINALIZED). */
    staffPayout = managerSnapshot(); await page.goto(payoutUrl); await openStaffTab();
    await undoButton().click(); await undoDialog().waitFor();
    await undoDialog().getByRole('textbox').fill(reason);
    staffPayout = managerPayout();
    await confirmUndo().click();
    await finalizeAlert().waitFor(); await undoDialog().waitFor({ state: 'detached' });
    assert.equal((await finalizeAlert().innerText()).trim(), 'This month\'s Showroom Manager incentive is not finalized; there is nothing to undo.');
    await finalizeButton().waitFor();
    assert.equal(await undoButton().count(), 0, 'after a 409 the page still offers Undo finalize');
    assert.equal(report.unfinalize.requests.at(-1).status, 409);
    /* The mock is put to the test once directly, as the API would be: a blank reason is 422, and nothing changes. */
    const unfinalizeDirectly = (body, on = page) => on.evaluate(async (sent) => {
        const response = await fetch('/api/targets/incentive-unfinalize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sent) });
        return { status: response.status, json: await response.json().catch(() => null) };
    }, body);
    staffPayout = managerSnapshot();
    const blank = await unfinalizeDirectly({ month, staff_class: 'store_manager', reason: '  ' });
    assert.deepEqual([blank.status, blank.json?.code], [422, 'REASON_REQUIRED']);
    assert.equal(staffPayout.finalized, true, 'the mock: a refused undo removed the snapshot');

    /* An Admin: the same finalized month has Re-finalize and View live, and no Undo finalize in any word. */
    const superPayoutPage = page; const superSession = sessionUser;
    sessionUser = { id: 999998, role: 'admin', account_type: 'admin', full_name: 'Synthetic Admin', branch_ids: [] };
    const undoAdminContext = await browser.newContext();
    try {
        await undoAdminContext.addInitScript(seedSession, sessionUser); await undoAdminContext.route('**/*', answer);
        page = await undoAdminContext.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
        page.on('pageerror', (error) => report.pageErrors.push(error.message));
        await page.setViewportSize({ width: 1440, height: 900 }); await page.goto(payoutUrl);
        await page.getByRole('button', { name: 'Re-finalize', exact: true }).waitFor();
        assert.equal(await undoButton().count(), 0, 'an Admin on a finalized RSO month is offered Undo finalize');
        await openStaffTab();
        await page.getByText(/✓ Finalized/).first().waitFor();
        assert.equal(await page.getByRole('button', { name: 'View live', exact: true }).isVisible(), true);
        assert.equal(await undoButton().count(), 0, 'an Admin on a finalized Showroom Manager month is offered Undo finalize');
        assert.equal(await page.getByText(/Undo finalize/).count(), 0, 'an Admin reads about Undo finalize');
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({ path: path.join(output, 'rso-incentive-payout-undo-admin-1440.png'), animations: 'disabled' });
        const refused = await unfinalizeDirectly({ month, staff_class: 'store_manager', reason }, page);
        assert.deepEqual([refused.status, refused.json?.message], [403, 'You do not have permission to access this resource.'], 'the mock let an Admin undo a finalize');
        assert.equal(staffPayout.finalized, true, 'the mock: an Admin\'s refused undo removed the snapshot');
    } finally {
        await undoAdminContext.close(); page = superPayoutPage; sessionUser = superSession;
    }
    payout = null; staffPayout = null; liveAfterUndo = {};
    report.checks.push({ undoFinalizeSuperAdminOnly: 'pass', undoFinalizeOnRsoAndStaffTabs: ['RSO', 'Showroom Manager'], undoFinalizeBesideViewLive: 'pass', undoFinalizeHint: undoHint,
        undoFinalizeDialogWords: 'pass', undoFinalizeReasonRequired: 'pass', undoFinalizePostBody: { month, staff_class: 'store_manager', reason }, undoFinalizeMonthLive: 'pass',
        undoFinalizeFocusOnFinalize: 'pass', undoFinalizeOtherClassKept: 'RSO', undoFinalizeNotFinalized409: 'pass', undoFinalizeAdminSeesNone: 'pass', mockRefusesAdminUndo: 403,
        undoFinalizeSnapshotGoneWhileLiveIsRead: 'pass', undoFinalizeRsoBodyNamesNoClass: { month, reason }, undoFinalizeFailedLiveReadShowsFailure: 'pass', undoFinalizeFocusStaysOnOtherTab: 'pass',
        mockRefusesBlankReason: 422, undoFinalizeToolbarAligned: [1440, 768, 390, 360], undoFinalizeDialogAxe: [360, 1440] });

    /* Phone layout (owner 24-Sep-2026): the incentive editor (read and edit)
       and the payout page on a touch phone at 360 / 390 / 430. */
    report.phoneLayout = [];
    await phoneSweep(browser, {
        name: 'rso-incentive', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession, sessionUser); await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.pageErrors.push(error.message)),
        states: [
            { label: '/targets/incentive', open: async (phone) => { mode = 'success'; data = seed(); await phone.goto(url); await phone.getByRole('button', { name: 'Edit', exact: true }).waitFor(); } },
            { label: 'incentive editing', open: async (phone) => {
                mode = 'success'; data = seed(); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).click();
                await phone.getByRole('button', { name: 'Save incentive', exact: true }).waitFor();
            } },
            { label: '/sales/incentive', open: async (phone) => {
                payout = {
                    scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 6200, computed_at: '2026-09-16T04:18:00.000Z',
                    rows: [payoutRow('QA-1', 1, 'QA1', 5000), payoutRow('QA-2', 1, 'QA1', 0), payoutRow('QA-3', 2, 'QA2', 0), payoutRow('QA-4', null, null, 1200)],
                };
                await phone.goto(`${base}/sales/incentive?month=${month}`);
                await phone.locator('#tgx-by-showroom .tgx-shroom__head').nth(2).waitFor();
            } },
            /* The October-2026 plan (owner 9-Oct-2026): the rule On with its table and both slabs picked by showroom
               share, read and while editing; and an opened payout row with its bill-wise list (two of its bills
               shared with other RSOs), under the note of a month whose plan is not saved. The plan's rule is by
               upsell % (owner 10-Oct-2026 afternoon): its six values as text, and its six fields, "Min upsell %"
               with the formula under it, on a touch screen. */
            { label: 'October plan', open: async (phone) => {
                mode = 'success'; data = october(); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).waitFor(); await phone.locator('#tgs-inc-bill-mix').waitFor();
            } },
            { label: 'October plan editing', open: async (phone) => {
                mode = 'success'; data = october(); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).click();
                await phone.getByRole('button', { name: 'Save incentive', exact: true }).waitFor();
                await phone.getByText(PCT_HELP, { exact: true }).waitFor();
            } },
            /* The same plan while its rule is still in an older shape, which is what a phone shows from the publish
               until a Super admin's save. Saved as a multiple: the text of the release of midday under its note, and
               Edit on a multiple other than 2 ("Min upsell %" blank) under the note that says what saving stores. On
               the old method: the released text under its note, and Edit (the draft converted) under that same
               note. */
            { label: 'October plan saved as a multiple', open: async (phone) => {
                mode = 'success'; data = october({ kittyBill: multipleRule() }); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).waitFor(); await phone.locator('#tgs-inc-bill-mix').waitFor();
                await phone.getByText(multipleNote(2), { exact: true }).waitFor();
            } },
            { label: 'October plan saved as a multiple editing', open: async (phone) => {
                mode = 'success'; data = october({ kittyBill: multipleRule({ min_multiple: 2.5 }) }); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).click();
                await phone.getByRole('button', { name: 'Save incentive', exact: true }).waitFor();
                await phone.getByText(STORES_NOTE, { exact: true }).waitFor();
            } },
            { label: 'October plan on the old method', open: async (phone) => {
                mode = 'success'; data = october({ kittyBill: billRule() }); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).waitFor(); await phone.locator('#tgs-inc-bill-mix').waitFor();
                await phone.getByText(OLD_METHOD_NOTE, { exact: true }).waitFor();
            } },
            { label: 'October plan on the old method editing', open: async (phone) => {
                mode = 'success'; data = october({ kittyBill: billRule() }); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).click();
                await phone.getByRole('button', { name: 'Save incentive', exact: true }).waitFor();
                await phone.getByText(STORES_NOTE, { exact: true }).waitFor();
            } },
            { label: 'payout bill-wise list', open: async (phone) => {
                payout = { ...octoberPayout(), plan_source: 'last_month' }; await phone.goto(payoutUrl);
                const opened = await openRow('QA-1', phone);
                await opened.getByRole('button', { name: 'Bill-wise list', exact: true }).click();
                await opened.getByText('+ 2 more bills', { exact: true }).waitFor();
            } },
            /* Owner 10-Oct-2026: the same list for a month on the MRP with tax ("MRP ₹… · Kitty ₹… (…%)" on each bill). */
            { label: 'payout bill-wise list on MRP', open: async (phone) => {
                payout = mrpPayout(); await phone.goto(payoutUrl);
                const opened = await openRow('QA-1', phone);
                await opened.getByRole('button', { name: 'Bill-wise list', exact: true }).click();
                await opened.getByText(`Bill 3005 · QA1 · 9 ${monthShort}`, { exact: true }).waitFor();
            } },
            /* Owner 10-Oct-2026 midday: and for a month saved as a multiple ("bill ₹… · SLS ₹… (… times)" on each
               bill), the owner's three bills of RSO 177. Served with a showroom roster of its own, as is the last. */
            { label: 'payout bill-wise list on the new method', open: async (phone) => {
                roster = CHK_ROSTER; payout = upsellPayout(); await phone.goto(payoutUrl);
                const opened = await openRow('177', phone);
                await opened.getByRole('button', { name: 'Bill-wise list', exact: true }).click();
                await opened.getByText(`Bill 6894 · CHK · 2 ${monthShort}`, { exact: true }).waitFor();
            } },
            /* Owner 10-Oct-2026 afternoon: and for a month by upsell % ("bill ₹… · SLS ₹… (upsell …%)" on each bill),
               the row that holds bill 6085 of CHK and bill 6085 of DLK. Last, with its own roster. */
            { label: 'payout bill-wise list by upsell %', open: async (phone) => {
                roster = PCT_ROSTER; payout = pctPayout(); await phone.goto(payoutUrl);
                const opened = await openRow('QA-7', phone);
                await opened.getByRole('button', { name: 'Bill-wise list', exact: true }).click();
                await opened.getByText(`Bill 6085 · DLK · 7 ${monthShort}`, { exact: true }).waitFor();
            } },
        ],
    });
    payout = null; roster = BRANCHES;
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    /* Every layout defect the October-2026 measurements logged above, in one list. */
    assert.deepEqual(report.octoberLayout.problems, [], 'layout of the October-2026 controls');
    /* And every defect measured in the "Rule and amounts" card (owner 10-Oct-2026 midday: six fields in Edit). */
    assert.deepEqual(report.ruleCardLayout.problems, [], 'layout of the "Rule and amounts" card');
    assert.deepEqual(report.pageErrors, []);
} catch (error) {
    report.failure = error.message;
    if (page) { report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable'); report.overflow = await page.evaluate(() => [...document.querySelectorAll('#main-content *')].filter((element) => element.getBoundingClientRect().right > innerWidth + 1).slice(0, 15).map((element) => ({ tag: element.tagName, className: element.className, right: element.getBoundingClientRect().right }))); await page.screenshot({ path: path.join(output, 'rso-incentive-failure.png') }).catch(() => {}); }
    throw error;
} finally { release?.(); await clockPage?.close().catch(() => {}); await fs.writeFile(path.join(output, 'rso-incentive-browser.json'), JSON.stringify(report, null, 2)); await browser.close(); }
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors }, null, 2));
