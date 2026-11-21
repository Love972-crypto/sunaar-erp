import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { toReportCsv } from '../src/utils/csv.js';
import { payoutReportColumns, payoutReportCsv } from '../src/pages/targets/targetEditorModel.js';
import {
    PAYOUT_MONTH_OVER_TEXT, PAYOUT_POSSIBILITY_BLANK_TEXT, PAYOUT_WHAT_IF_NOTE, payoutConditionText, payoutCouldGet, payoutGateInfo, payoutGateLabel,
    payoutGateNeedsText, payoutHeadWhatIf, payoutLiveWhatIf, payoutPossibilityMissingText, payoutReportInfoRows, payoutWhatIfMissingText,
    payoutPeriodText, payoutWindowLabel, payoutWorkbookSheets,
} from '../src/pages/targets/payoutWorkbook.js';
import { buildXlsx } from '../src/utils/xlsxWriter.js';

/* Incentive (₹) "Download Excel" and the what-if words (owner 22-Oct-2026).
   The CSV must stay byte for byte what it was ("abhi jese download ho rha h
   wo to chahiye he chahiye"), the Excel carries the CSV's sheet, every line
   of the opened row, and the what-if; nothing assumes a count of slabs,
   cycles, conditions or tiers ("kal ko change ho to khud adjust kare").
   Round 2 (owner 22-Oct-2026, 13:05–13:37: "ek 10th class ka bacha bhi
   samjh jaye", Simple English, "curnet opporchunaty ke base pr"): each head
   reads "Your Diamond sale: ₹5,43,017 / You get 0.25% now (…) / a small slab
   table with ← you get this now, ← if store sale reaches 80%, (top slab) /
   Next slab: …", Kitty shows only the running cycle's table, one box "What
   you could get", only while the month is running.
   Round 3 (owner 22-Oct-2026, 14:55: "Muje Diamond, PJWS, Kitty ka alag alag
   sheet bna do … colon wise chaiye … target ach posibilty ke sath"; 15:00:
   "Aisa banao, purani 2 sheet hata do"): the file is Report info, Payout,
   one sheet per head (one row per person, one thing per column: target and
   achievement, condition, slab now, what it paid, then the possibility),
   Kitty on bill one row per bill, Scoring, and What you could get; Details
   and Slab table are gone. The what-if figures are the server's
   (row.what_if); these fixtures are hand-made in its shape, with the
   figures of the owner's approved design. */

const HEAD_DEFS_RSO = [
    { key: 'diamond', label: 'Diamond' }, { key: 'antique', label: 'Antique / PJWS' }, { key: 'kitty', label: 'Kitty' },
    { key: 'kitty_bill', label: 'Kitty on bill' }, { key: 'collection', label: 'Collection' }, { key: 'special_other', label: 'Special (other)' },
];
const HEAD_DEFS_STAFF = [{ key: 'sale', label: 'Sale' }, { key: 'diamond', label: 'Diamond' }, { key: 'antique', label: 'Antique / PJWS' }, { key: 'kitty', label: 'Kitty' }];
const META = { report: 'RSO incentive payout', scope: 'All showrooms', filters: [['Month', 'Oct 2026'], ['Class', 'RSO'], ['View', 'Live estimate']],
    dateBasis: 'Sales, Kitty and collection in Oct 2026 (IST)', asOf: 'Computed 22 Oct 2026, 11:30', coverage: '3 RSOs · grand total ₹1,00,000',
    generatedAt: new Date('2026-10-22T06:00:00Z'), notes: [['Showroom share', 'Diamond and Antique / PJWS: the slab is picked by showroom share.']] };

/* ---------- the frozen CSV: payoutReportCsv exactly as it was before 22-Oct-2026 ---------- */

const payoutBranchId = (value) => {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const frozenPayoutReportCsv = ({ rows = [], headDefs = [], meta = {} } = {}) => {
    const scoreParams = [];
    const seen = new Set();
    for (const row of rows) {
        for (const param of (row.scoring?.params || [])) {
            if (!seen.has(param.param_key)) { seen.add(param.param_key); scoreParams.push({ key: param.param_key, label: param.label }); }
        }
    }
    const hasScoring = scoreParams.length > 0;
    const rupees = (value) => {
        const number = Number(value);
        return value === null || value === undefined || value === '' || !Number.isFinite(number) ? '' : Math.round(number);
    };
    const headRupees = (value) => rupees(value ?? 0);
    const pct = (value) => (value === null || value === undefined ? '' : value);
    const paramOf = (row, key) => (row.scoring?.params || []).find((param) => param.param_key === key);
    const columns = [
        { key: 'emp_code', label: 'Emp Code', text: true, format: (value) => value ?? '' },
        { key: 'name', label: 'Name', format: (value) => value ?? '' },
        { key: 'branch_code', label: 'Showroom', text: true, format: (value, row) => value || (payoutBranchId(row.branch_id) == null ? 'Unassigned' : '') },
        ...headDefs.map((head) => ({ key: `heads.${head.key}.total`, label: `${head.label} (₹)`, format: headRupees })),
    ];
    if (hasScoring) columns.push({ key: 'base_incentive', label: 'Base Incentive (₹)', format: (value, row) => rupees(value ?? row.total) });
    columns.push({ key: 'total', label: 'Incentive Total (₹)', format: rupees });
    if (hasScoring) {
        columns.push({ key: 'scoring.total_score_pct', label: 'Score %', format: pct });
        columns.push({ key: 'scoring.payout_pct', label: 'Payout %', format: pct });
        for (const param of scoreParams) {
            columns.push({ key: `score:${param.key}:score`, label: `${param.label} Score`, format: (_value, row) => paramOf(row, param.key)?.score ?? '' });
            columns.push({ key: `score:${param.key}:ach`, label: `${param.label} Ach %`, format: (_value, row) => pct(paramOf(row, param.key)?.ach_pct) });
        }
    }
    return { csv: toReportCsv(meta, rows, columns), hasScoring };
};

/* ---------- the Nimra-like row (owner's screenshot, MMK, Oct 2026, as of 22 Oct) ----------
   Diamond: showroom share 7.74% reaches the 0.3% slab, paid at 0.25% (store sale < 80% → one slab down) on own sale ₹5,43,017.
   Antique: share 29.57% reaches 0.25%, paid 0.2% on ₹57,39,261. Kitty K = 3, carry: P1 Final ₹99,000 and P2 ₹1,72,000 reach 10%,
   paid 8.5% (collection < 75%); P3 running at ₹0, slab 3%. Kitty on bill ₹200. Not scored (showroom off). */

const DIAMOND_SLABS = [[1, 0, 0.2], [2, 5, 0.25], [3, 7.5, 0.3], [4, 10, 0.35]];
const ANTIQUE_SLABS = [[1, 0, 0.15], [2, 20, 0.2], [3, 25, 0.25], [4, 35, 0.3]];
const KITTY_SLABS = [[1, 0, 3], [2, 50, 5], [3, 100, 8.5], [4, 150, 10]];
const pctPay = (value, rate) => Math.round(value * rate) / 100;

/* One ladder part from [no, from %, rate] and the figures per slab. */
const ladderPart = ({ period = null, value, reached, paid, pay, slabs, perSlab = () => ({}) }) => ({
    period, value, now_pct: null, target: null, reached, paid, pay, negative: value != null && value < 0,
    slabs: slabs.map(([no, from, rate]) => ({
        no, from_pct: from, rate, rate_type: 'pct', pay_on_value: value == null || value < 0 ? null : pctPay(value, rate),
        paid_if_reached: null, pay_if_reached: null, total_if_reached: null,
        paid_if_reached_all_met: null, pay_if_reached_all_met: null, total_if_reached_all_met: null,
        more: null, pays_after: null, total_after: null,
        ...perSlab(no),
    })),
});

const NIMRA_TOTAL = 36071.06;
const nimraWhatIf = () => ({
    as_of: '2026-10-22',
    running: true,
    heads: [
        {
            head: 'diamond', basis: 'showroom_share', measure: 'share', value_kind: 'own_sale', shift: { down: 1, up: 0 },
            parts: [ladderPart({
                value: 543017, reached: 3, paid: 2, pay: 1357.54, slabs: DIAMOND_SLABS,
                perSlab: (no) => ({
                    paid_if_reached: Math.max(1, no - 1), pay_if_reached: [1086.03, 1086.03, 1357.54, 1629.05][no - 1],
                    total_if_reached: [35799.55, 35799.55, 36071.06, 36342.57][no - 1],
                    paid_if_reached_all_met: no, pay_if_reached_all_met: [1086.03, 1357.54, 1629.05, 1900.56][no - 1],
                    total_if_reached_all_met: [42734.18, 43005.69, 43277.2, 43548.71][no - 1],
                    ...(no === 4 ? { more: 2352475, pays_after: 8686.48, total_after: 43400 } : {}),
                }),
            })],
        },
        {
            head: 'antique', basis: 'showroom_share', measure: 'share', value_kind: 'own_sale', shift: { down: 1, up: 0 },
            parts: [ladderPart({
                value: 5739261, reached: 3, paid: 2, pay: 11478.52, slabs: ANTIQUE_SLABS,
                perSlab: (no) => ({
                    paid_if_reached: Math.max(1, no - 1), pay_if_reached: [8608.89, 8608.89, 11478.52, 14348.15][no - 1],
                    total_if_reached: [33201.43, 33201.43, 36071.06, 38940.69][no - 1],
                    paid_if_reached_all_met: no, pay_if_reached_all_met: [8608.89, 11478.52, 14348.15, 17217.78][no - 1],
                    total_if_reached_all_met: [37537.94, 40407.57, 43277.2, 46146.83][no - 1],
                    ...(no === 4 ? { more: 1234567, pays_after: 21021.48, total_after: 45614.02 } : {}),
                }),
            })],
        },
        {
            head: 'kitty', basis: 'kitty_cycles', measure: 'target', value_kind: 'kitty_final', shift: { down: 1, up: 0 },
            parts: [
                ladderPart({ period: { no: 1, from: '2026-10-01', to: '2026-10-10', running: false, not_started: false }, value: 99000, reached: 4, paid: 3, pay: 8415, slabs: KITTY_SLABS,
                    perSlab: (no) => ({ paid_if_reached: Math.max(1, no - 1), pay_if_reached: [2970, 2970, 4950, 8415][no - 1], paid_if_reached_all_met: no, pay_if_reached_all_met: [2970, 4950, 8415, 9900][no - 1] }) }),
                ladderPart({ period: { no: 2, from: '2026-10-11', to: '2026-10-20', running: false, not_started: false }, value: 172000, reached: 4, paid: 3, pay: 14620, slabs: KITTY_SLABS,
                    perSlab: (no) => ({ paid_if_reached: Math.max(1, no - 1), pay_if_reached: [5160, 5160, 8600, 14620][no - 1], paid_if_reached_all_met: no, pay_if_reached_all_met: [5160, 8600, 14620, 17200][no - 1] }) }),
                ladderPart({ period: { no: 3, from: '2026-10-21', to: '2026-10-31', running: true, not_started: false }, value: 0, reached: 1, paid: 1, pay: 0, slabs: KITTY_SLABS,
                    perSlab: (no) => ({
                        paid_if_reached: Math.max(1, no - 1), pay_if_reached: 0, total_if_reached: NIMRA_TOTAL, paid_if_reached_all_met: no, pay_if_reached_all_met: 0,
                        ...(no > 1 ? { more: [null, 20500, 41000, 61500][no - 1], pays_after: [null, 615, 2050, 5227.5][no - 1], total_after: [null, 36686.06, 37121.06, 41298.56][no - 1] } : {}),
                    }) }),
            ],
        },
    ],
    gates: [
        { metric: 'store_total_sale', category: null, dir: 'down', threshold_pct: 80, now_pct: 72.34, showrooms: ['MMK'], more: 9955570,
            changes: [
                { head: 'diamond', period_no: null, from: 1357.54, to: 1629.05, slab_from: 2, slab_to: 3, rate_from: 0.25, rate_to: 0.3 },
                { head: 'antique', period_no: null, from: 11478.52, to: 14348.15, slab_from: 2, slab_to: 3, rate_from: 0.2, rate_to: 0.25 },
            ],
            base_from: NIMRA_TOTAL, base_to: 39212.2, total_from: NIMRA_TOTAL, total_to: 39212.2, gain: 3141.14 },
        { metric: 'collection', category: null, dir: 'down', threshold_pct: 75, now_pct: 60, showrooms: null, more: 75000,
            changes: [
                { head: 'kitty', period_no: 1, from: 8415, to: 9900, slab_from: 3, slab_to: 4, rate_from: 8.5, rate_to: 10 },
                { head: 'kitty', period_no: 2, from: 14620, to: 17200, slab_from: 3, slab_to: 4, rate_from: 8.5, rate_to: 10 },
            ],
            base_from: NIMRA_TOTAL, base_to: 40136.06, total_from: NIMRA_TOTAL, total_to: 40136.06, gain: 4065 },
    ],
    combined: [
        { key: 'all_conditions', payout_pct: null, base_from: NIMRA_TOTAL, base_to: 43277.2, total_from: NIMRA_TOTAL, total_to: 43277.2, gain: 7206.14,
            changes: [
                { head: 'diamond', period_no: null, from: 1357.54, to: 1629.05, slab_from: 2, slab_to: 3, rate_from: 0.25, rate_to: 0.3 },
                { head: 'antique', period_no: null, from: 11478.52, to: 14348.15, slab_from: 2, slab_to: 3, rate_from: 0.2, rate_to: 0.25 },
                { head: 'kitty', period_no: 1, from: 8415, to: 9900, slab_from: 3, slab_to: 4, rate_from: 8.5, rate_to: 10 },
                { head: 'kitty', period_no: 2, from: 14620, to: 17200, slab_from: 3, slab_to: 4, rate_from: 8.5, rate_to: 10 },
            ] },
        { key: 'all_top', payout_pct: null, base_from: NIMRA_TOTAL, base_to: 46418.34, total_from: NIMRA_TOTAL, total_to: 46418.34, gain: 10347.28,
            changes: [
                { head: 'diamond', period_no: null, from: 1357.54, to: 1900.56, slab_from: 2, slab_to: 4, rate_from: 0.25, rate_to: 0.35 },
                { head: 'antique', period_no: null, from: 11478.52, to: 17217.78, slab_from: 2, slab_to: 4, rate_from: 0.2, rate_to: 0.3 },
                { head: 'kitty', period_no: 1, from: 8415, to: 9900, slab_from: 3, slab_to: 4, rate_from: 8.5, rate_to: 10 },
                { head: 'kitty', period_no: 2, from: 14620, to: 17200, slab_from: 3, slab_to: 4, rate_from: 8.5, rate_to: 10 },
                { head: 'kitty', period_no: 3, from: 0, to: 0, slab_from: 1, slab_to: 4, rate_from: 3, rate_to: 10 },
            ] },
    ],
    score: null,
});

const nimra = () => ({
    rso_key: 'MMK:0255', emp_code: '0255', name: 'Nimra', branch_code: 'MMK', branch_id: 3,
    heads: {
        diamond: { basis: 'showroom_share', share_pct: 7.74, share_actual: 7287216, share_total: 94044430, actual: 543017, slab_no: 2, slab_rate: 0.25, slab_down: 1,
            gates: ['store_total_sale < 80%'], slab_pay: 1357.54, tag_bonus_pay: 0, special_sale: 0, special_pay: 0, total: 1357.54 },
        antique: { basis: 'showroom_share', share_pct: 29.57, share_actual: 27808941, share_total: 94044430, actual: 5739261, slab_no: 2, slab_rate: 0.2, slab_down: 1,
            gates: ['store_total_sale < 80%'], slab_pay: 11478.52, tag_bonus_pay: 0, special_sale: 0, special_pay: 0, total: 11478.52 },
        kitty: { target: 123000, actual: 300000, net_value: 271000, achievement_pct: 243.9, slab_down: 1, gates: ['collection < 75%'], pay: 23035, negative_cut: 0, total: 23035,
            negative_basis: 'carry_next_period', carry_dropped: 0, periods_count: 3,
            periods: [
                { no: 1, from: '2026-10-01', to: '2026-10-10', target: 41000, actual: 125000, net_value: 99000, achievement_pct: 304.9, slab_rate: 8.5, pay: 8415, negative_cut: 0, carry_in: 0, premature: 26000, final_value: 99000, total: 8415 },
                { no: 2, from: '2026-10-11', to: '2026-10-20', target: 41000, actual: 175000, net_value: 172000, achievement_pct: 426.8, slab_rate: 8.5, pay: 14620, negative_cut: 0, carry_in: 0, premature: 3000, final_value: 172000, total: 14620 },
                { no: 3, from: '2026-10-21', to: '2026-10-31', target: 41000, actual: 0, net_value: 0, achievement_pct: 0, slab_rate: 3, pay: 0, negative_cut: 0, carry_in: 0, premature: 0, final_value: 0, total: 0 },
            ] },
        kitty_bill: { bills: 2, counts: { gold_plain: 2 }, pay: { gold_plain: 200 }, method: 'sls_upsell', min_multiple: 2, min_upsell_pct: 50, total: 200,
            list: [
                { invno: '6851', showroom: 'MMK', date: '2026-10-03', bill_value: 84930, sls_amount: 40000, upsell_pct: 52.9, mix: 'gold_plain', paid_as: 'gold_plain', rate: 100, amount: 100 },
                { invno: '6902', showroom: 'MMK', date: '2026-10-12', bill_value: 50000, sls_amount: 20000, upsell_pct: 60, mix: 'gold_plain', paid_as: 'gold_plain', rate: 100, amount: 100 },
            ] },
    },
    base_incentive: NIMRA_TOTAL, total: NIMRA_TOTAL, scoring: { skipped: true },
    what_if: nimraWhatIf(),
});

/* The same Nimra on a scored month (score 95% → payout 100%), as the owner's approved box reads it (13:15 IST). */
const nimraScored = () => {
    const row = nimra();
    row.scoring = { total_score_pct: 95, payout_pct: 100, params: [
        { param_key: 'mystery_audit', label: 'Mystery Audit', section: 1, weightage: 100, target_pct: 100, base: 100, actual: 95, ach_pct: 95, score: 95, source: 'manual' },
    ] };
    row.what_if.combined.forEach((entry) => { entry.payout_pct = 100; });
    row.what_if.combined.push({ key: 'all_top_best_score', payout_pct: 120, base_from: NIMRA_TOTAL, base_to: 46418.34, total_from: NIMRA_TOTAL,
        total_to: 55702.01, gain: 19630.95, changes: row.what_if.combined[1].changes });
    row.what_if.score = { score_pct: 95, payout_pct: 100, base: NIMRA_TOTAL, negative: false, tiers: [
        { from_pct: 0, up_to_pct: 90, payout_pct: 90, total: 32463.95, now: false },
        { from_pct: 90.1, up_to_pct: 100.99, payout_pct: 100, total: NIMRA_TOTAL, now: true },
        { from_pct: 101, up_to_pct: 124.99, payout_pct: 110, total: 39678.17, now: false },
        { from_pct: 125, up_to_pct: null, payout_pct: 120, total: 43285.27, now: false },
    ] };
    return row;
};

/* A scored RSO on own targets: special tags, a Kitty month on Previous slab with a cut, a collection head, a manual score. */
const asha = () => ({
    rso_key: 'QA1:0012', emp_code: '0012', name: 'Asha', branch_code: 'QA1', branch_id: 4,
    heads: {
        diamond: { target: 1500000, actual: 1650000, achievement_pct: 110, slab_rate: 0.5, slab_down: 0, gates: [], slab_pay: 8000, tag_bonus_pay: 450, special_sale: 50000, special_pay: 1200, total: 9650 },
        kitty: { target: 200000, actual: 150000, net_value: 140000, achievement_pct: 75, slab_down: 0, gates: [], pay: 4200, negative_cut: 300, total: 3900, periods_count: 2,
            periods: [
                { no: 1, from: '2026-10-01', to: '2026-10-15', target: 100000, actual: 100000, net_value: 110000, achievement_pct: 100, slab_rate: 4, pay: 4400, negative_cut: 0, total: 4400 },
                { no: 2, from: '2026-10-16', to: '2026-10-31', target: 100000, actual: 50000, net_value: -20000, achievement_pct: 50, slab_rate: null, negative_cut: 500, cut_rate: 2.5, cut_from_period: 1, total: -500 },
            ] },
        collection: { target: 400000, actual: 380000, achievement_pct: 95, slab_rate: 0.3, slab_down: 0, gates: [], slab_pay: 1140, total: 1140 },
        special_other: { special_pay: 600, total: 600 },
    },
    base_incentive: 15290, total: 13761,
    scoring: { total_score_pct: 76.5, payout_pct: 90, payout_rate_applied: true, params: [
        { param_key: 'mystery_audit', label: 'Mystery audit', section: 1, source: 'manual', actual: 80, target_pct: 90, ach_pct: 88.9, weightage: 20, score: 17.8, manual_score: true, auto_score: 15 },
        { param_key: 'walkins', label: 'Walk-ins', section: 2, actual: 120, target: 150, ach_pct: 80, weightage: 10, score: 8 },
    ] },
    what_if: {
        as_of: '2026-10-22', running: true,
        heads: [
            { head: 'diamond', basis: 'own_target', measure: 'target', value_kind: 'own_sale', shift: { down: 0, up: 0 },
                parts: [{ period: null, value: 1600000, now_pct: 110, target: 1500000, reached: 2, paid: 2, pay: 8000, negative: false,
                    slabs: [
                        { no: 1, from_pct: 0, rate: 0.25, rate_type: 'pct', pay_on_value: 4000, paid_if_reached: 1, pay_if_reached: 4000, total_if_reached: 9936, paid_if_reached_all_met: 1, pay_if_reached_all_met: 4000, total_if_reached_all_met: 9936, more: null, pays_after: null, total_after: null },
                        { no: 2, from_pct: 100, rate: 0.5, rate_type: 'pct', pay_on_value: 8000, paid_if_reached: 2, pay_if_reached: 8000, total_if_reached: 13761, paid_if_reached_all_met: 2, pay_if_reached_all_met: 8000, total_if_reached_all_met: 13761, more: null, pays_after: null, total_after: null },
                        { no: 3, from_pct: 120, rate: 2000, rate_type: 'flat', pay_on_value: 2000, paid_if_reached: 3, pay_if_reached: 2000, total_if_reached: 8361, paid_if_reached_all_met: 3, pay_if_reached_all_met: 2000, total_if_reached_all_met: 8361, more: 150000, pays_after: 2000, total_after: 8361 },
                    ] }] },
        ],
        gates: [
            { metric: 'kitty_vs_store_kitty', category: null, dir: 'up', threshold_pct: 110, now_pct: 95, showrooms: ['QA1'], more: 25000,
                changes: [{ head: 'kitty', period_no: 1, from: 4400, to: 5500, slab_from: 1, slab_to: 2, rate_from: 4, rate_to: 5 }],
                base_from: 15290, base_to: 16390, total_from: 13761, total_to: 14751, gain: 990 },
        ],
        combined: [
            { key: 'all_top', payout_pct: 90, base_from: 15290, base_to: 20000, total_from: 13761, total_to: 18000, gain: 4239,
                changes: [{ head: 'diamond', period_no: null, from: 8000, to: 2000, slab_from: 2, slab_to: 3, rate_from: 0.5, rate_to: 2000 }] },
            { key: 'all_top_best_score', payout_pct: 120, base_from: 15290, base_to: 20000, total_from: 13761, total_to: 24000, gain: 10239,
                changes: [{ head: 'diamond', period_no: null, from: 8000, to: 2000, slab_from: 2, slab_to: 3, rate_from: 0.5, rate_to: 2000 }] },
        ],
        score: { score_pct: 76.5, payout_pct: 90, base: 15290, negative: false, tiers: [
            { from_pct: 0, up_to_pct: 90, payout_pct: 90, total: 13761, now: true },
            { from_pct: 90.1, up_to_pct: 100.99, payout_pct: 100, total: 15290, now: false },
            { from_pct: 101, up_to_pct: null, payout_pct: 120, total: 18348, now: false },
        ] },
    },
});

/* A row the server could not re-check to the paisa (no what_if), with a carry month: carried, last-cycle cut, not started. */
const ravi = () => ({
    rso_key: 'QA2:0300', emp_code: '0300', name: 'Ravi', branch_code: null, branch_id: null,
    heads: {
        kitty: { target: 120000, actual: 60000, net_value: -15000, achievement_pct: 50, slab_down: 0, gates: [], pay: 0, negative_cut: 900, total: -900,
            negative_basis: 'carry_next_period', periods_count: 3,
            periods: [
                { no: 1, from: '2026-10-01', to: '2026-10-10', target: 40000, actual: 12000, net_value: -6000, achievement_pct: 30, slab_rate: null, pay: 0, negative_cut: 0, carry_in: 0, premature: 18000, final_value: -6000, total: 0 },
                { no: 2, from: '2026-10-11', to: '2026-10-20', target: 40000, actual: 48000, net_value: -3000, achievement_pct: 120, slab_rate: null, pay: 0, negative_cut: 900, cut_rate: 10, carry_in: -6000, premature: 51000, final_value: -9000, total: -900 },
                { no: 3, from: '2026-10-21', to: '2026-10-31', target: 40000, actual: 0, net_value: 0, achievement_pct: 0, slab_rate: null, pay: 0, negative_cut: 0, not_started: true, carry_in: 0, premature: 0, final_value: null, total: 0 },
            ] },
        kitty_bill: { bills: 103, counts: { diamond: 103 }, pay: { diamond: 10300 }, total: 10300, list_more: 101, min_share_pct: 10,
            list: [
                { invno: '1', showroom: 'QA2', date: '2026-10-02', bill_value: 1000, kitty_amount: 150, share_pct: 15, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 50, rsos: 2 },
                { invno: '2', showroom: 'QA2', date: '2026-10-02', bill_value: 1000, kitty_amount: 150, share_pct: 15, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 },
            ] },
    },
    showrooms: [{ code: 'QA1', from: '2026-10-01', to: '2026-10-12' }, { code: 'QA2', from: '2026-10-13', to: '2026-10-31' }],
    base_incentive: 9400, total: 9400, scoring: { skipped: true },
});

/* A Showroom Manager: Sale on flat slabs, Diamond / Antique by store share with the 80% gate. */
const manager = () => ({
    rso_key: 'store_manager:SM1', emp_code: 'SM1', name: 'Manager MMK', branch_code: 'MMK', branch_id: 3,
    heads: {
        sale: { achievement_pct: 72.1, slab_rate: null, slab_pay: 5000, slab_down: 0, gates: [], total: 5000, target: 130000000, actual: 94044430 },
        diamond: { achievement_pct: 7.7, slab_rate: 0.1, slab_pay: 7287.22, slab_down: 1, gates: ['store sale < 80%'], total: 7287.22, actual: 7287216 },
        antique: { achievement_pct: 29.6, slab_rate: 0.05, slab_pay: 13904.47, slab_down: 0, gates: [], total: 13904.47, actual: 27808941 },
        kitty: { achievement_pct: 85, slab_rate: 1, slab_pay: 2710, slab_down: 0, gates: [], total: 2710, target: 3500000, actual: 2975000, net_value: 271000 },
    },
    base_incentive: 28901.69, total: 28901.69, scoring: { skipped: true },
    what_if: {
        as_of: '2026-10-22', running: true,
        heads: [
            { head: 'sale', basis: 'store_target', measure: 'target', value_kind: 'store_sale', shift: { down: 0, up: 0 },
                parts: [{ period: null, value: 94044430, now_pct: 72.1, target: 130000000, reached: 1, paid: 1, pay: 5000, negative: false, slabs: [
                    { no: 1, from_pct: 0, rate: 5000, rate_type: 'flat', pay_on_value: 5000, paid_if_reached: 1, pay_if_reached: 5000, total_if_reached: 28901.69, paid_if_reached_all_met: 1, pay_if_reached_all_met: 5000, total_if_reached_all_met: 28901.69, more: null, pays_after: null, total_after: null },
                    { no: 2, from_pct: 90, rate: 10000, rate_type: 'flat', pay_on_value: 10000, paid_if_reached: 2, pay_if_reached: 10000, total_if_reached: 33901.69, paid_if_reached_all_met: 2, pay_if_reached_all_met: 10000, total_if_reached_all_met: 33901.69, more: 22955570, pays_after: 10000, total_after: 36000 },
                ] }] },
            { head: 'diamond', basis: 'store_share', measure: 'share', value_kind: 'store_category_sale', shift: { down: 1, up: 0 },
                parts: [{ period: null, value: 7287216, now_pct: 7.74, target: null, reached: 2, paid: 1, pay: 7287.22, negative: false, slabs: [
                    { no: 1, from_pct: 0, rate: 0.1, rate_type: 'pct', pay_on_value: 7287.22, paid_if_reached: 1, pay_if_reached: 7287.22, total_if_reached: 28901.69, paid_if_reached_all_met: 1, pay_if_reached_all_met: 7287.22, total_if_reached_all_met: 28901.69, more: null, pays_after: null, total_after: null },
                    { no: 2, from_pct: 5, rate: 0.2, rate_type: 'pct', pay_on_value: 14574.43, paid_if_reached: 1, pay_if_reached: 7287.22, total_if_reached: 28901.69, paid_if_reached_all_met: 2, pay_if_reached_all_met: 14574.43, total_if_reached_all_met: 36188.9, more: null, pays_after: null, total_after: null },
                ] }] },
        ],
        gates: [
            { metric: 'store_sale_80', category: null, dir: 'down', threshold_pct: 80, now_pct: 72.34, showrooms: ['MMK'], more: 9955570,
                changes: [{ head: 'diamond', period_no: null, from: 7287.22, to: 14574.43, slab_from: 1, slab_to: 2, rate_from: 0.1, rate_to: 0.2 }],
                base_from: 28901.69, base_to: 36188.9, total_from: 28901.69, total_to: 36188.9, gain: 7287.21 },
        ],
        combined: [],
        score: null,
    },
});

const csvBody = (csv) => csv.split('\n\n').slice(1).join('\n\n');
/* A CSV line's cells as values: ="0012" unwrapped, the formula guard's leading ' dropped. */
const parseCsvLine = (line) => {
    const cells = [];
    let at = 0;
    while (at <= line.length) {
        let cell = '';
        if (line[at] === '"') {
            at += 1;
            while (at < line.length) {
                if (line[at] === '"' && line[at + 1] === '"') { cell += '"'; at += 2; } else if (line[at] === '"') { at += 1; break; } else { cell += line[at]; at += 1; }
            }
        }
        while (at < line.length && line[at] !== ',') { cell += line[at]; at += 1; }
        cells.push(cell);
        at += 1;
    }
    return cells.map((cell) => {
        const literal = /^="(.*)"$/.exec(cell);
        if (literal) return literal[1];
        return cell.startsWith('\'') ? cell.slice(1) : cell;
    });
};

/* ---------- the CSV stays byte for byte ---------- */

test('owner 22-Oct-2026: payoutReportCsv is byte-identical to the frozen pre-change function (scored, unscored, Kitty on bill on and off)', () => {
    const noBill = HEAD_DEFS_RSO.filter((head) => head.key !== 'kitty_bill');
    const unscored = [nimra(), ravi()];
    const cases = [
        { rows: [nimra(), asha(), ravi()], headDefs: HEAD_DEFS_RSO },
        { rows: unscored, headDefs: HEAD_DEFS_RSO },
        { rows: unscored, headDefs: noBill },
        { rows: [asha()], headDefs: noBill },
        { rows: [manager()], headDefs: HEAD_DEFS_STAFF },
        { rows: [{ ...asha(), scoring: { unavailable: true }, total: null, scoring_unavailable: true }], headDefs: HEAD_DEFS_RSO },
    ];
    for (const { rows, headDefs } of cases) {
        assert.deepEqual(payoutReportCsv({ rows, headDefs, meta: META }), frozenPayoutReportCsv({ rows, headDefs, meta: META }));
    }
    /* The columns carry their sheet type besides; toCsv never reads it. */
    const { columns, hasScoring } = payoutReportColumns({ rows: [asha()], headDefs: noBill });
    assert.equal(hasScoring, true);
    assert.deepEqual(columns.map((column) => column.type).slice(0, 4), ['text', 'text', 'text', 'money']);
    assert.deepEqual(columns.slice(-4).map((column) => [column.label, column.type]),
        [['Mystery audit Score', 'number'], ['Mystery audit Ach %', 'pct'], ['Walk-ins Score', 'number'], ['Walk-ins Ach %', 'pct']]);
});

/* ---------- round 3: the sheets, their order and presence ---------- */

const sheetsOf = (rows, extra = {}) => payoutWorkbookSheets({ rows, headDefs: HEAD_DEFS_RSO, meta: META, tabLabel: 'RSO', unit: 'RSO', isRso: true, ...extra });
const staffSheetsOf = (rows, extra = {}) => payoutWorkbookSheets({ rows, headDefs: HEAD_DEFS_STAFF, meta: META, tabLabel: 'Showroom Manager', unit: 'Showroom Manager', isRso: false, ...extra });
const sheetNamed = (sheets, name) => sheets.find((sheet) => sheet.name === name);
const headersOf = (sheet) => sheet.columns.map((column) => column.header);
/* A sheet's rows as { header: cell } with the blank cells left out. */
const recordsOf = (sheet) => sheet.rows.map((cells) => Object.fromEntries(sheet.columns.map((column, index) => [column.header, cells[index]])
    .filter(([, cell]) => cell !== null && cell !== undefined)));
const recordOf = (sheet, name) => recordsOf(sheet).find((record) => record.Name === name);

test('round 3: Report info, Payout, one sheet per head someone has, Kitty on bill, Scoring, What you could get — Details and Slab table gone; Report info names the sheets written', () => {
    const rows = [nimra(), asha(), ravi()];
    const sheets = sheetsOf(rows);
    assert.deepEqual(sheets.map((sheet) => sheet.name),
        ['Report info', 'Payout', 'Diamond', 'Antique - PJWS', 'Kitty', 'Collection', 'Kitty on bill', 'Scoring', 'What you could get']);
    assert.equal(sheets.some((sheet) => /Details|Slab table|Special/.test(sheet.name)), false);
    /* Report info: every CSV block line, in its order, without the '# '; then exactly the sheets written. */
    const csvMeta = payoutReportCsv({ rows, headDefs: HEAD_DEFS_RSO, meta: META }).csv.split('\n\n')[0].split('\n').map((line) => parseCsvLine(line));
    const info = sheets[0].rows;
    assert.deepEqual(info.slice(0, csvMeta.length), csvMeta.map(([key, value]) => [key.replace(/^# /, ''), value]));
    assert.deepEqual(info.at(-1), ['Sheets', 'Payout · Diamond · Antique - PJWS · Kitty · Collection · Kitty on bill · Scoring · What you could get']);
    assert.deepEqual(info.at(-1)[1].split(' · '), sheets.slice(1).map((sheet) => sheet.name));
    assert.deepEqual(payoutReportInfoRows({}, 0, ['Payout']).map(([key]) => key), ['Report', 'Filters', 'Timezone', 'Generated at', 'Coverage', 'Rows', 'Sheets']);
    /* A sheet only when someone in the download has the head: Nimra alone has no Collection and is not scored. */
    assert.deepEqual(sheetsOf([nimra()]).map((sheet) => sheet.name),
        ['Report info', 'Payout', 'Diamond', 'Antique - PJWS', 'Kitty', 'Kitty on bill', 'What you could get']);
    /* A month without the Kitty on bill rule has no such sheet. */
    const noRule = nimra();
    delete noRule.heads.kitty_bill;
    assert.deepEqual(sheetsOf([noRule], { csvHeadDefs: HEAD_DEFS_RSO.filter((head) => head.key !== 'kitty_bill') }).map((sheet) => sheet.name),
        ['Report info', 'Payout', 'Diamond', 'Antique - PJWS', 'Kitty', 'What you could get']);
    /* Staff tabs: Sale, Diamond, Antique / PJWS, Kitty, Scoring when scored, What you could get. */
    const scoredManager = manager();
    scoredManager.scoring = asha().scoring;
    assert.deepEqual(staffSheetsOf([scoredManager]).map((sheet) => sheet.name),
        ['Report info', 'Payout', 'Sale', 'Diamond', 'Antique - PJWS', 'Kitty', 'Scoring', 'What you could get']);
    /* Every new sheet freezes its header and Emp Code / Name / Showroom; Report info, Payout and What you could get are as they were. */
    for (const sheet of sheets) assert.equal(sheet.freezeCols, ['Report info', 'Payout', 'What you could get'].includes(sheet.name) ? undefined : 3, sheet.name);
    for (const sheet of sheets.slice(2, -1)) assert.deepEqual(headersOf(sheet).slice(0, 3), ['Emp Code', 'Name', 'Showroom'], sheet.name);
    /* Short headers, no long sentence in any cell of a head sheet. */
    for (const sheet of sheets.slice(2, -1)) {
        for (const cell of sheet.rows.flat()) assert.ok(typeof cell !== 'string' || cell.length <= 60, `${sheet.name}: "${cell}"`);
    }
});

test('Payout sheet: the CSV columns and cell values, cell for cell, on the CSV head list (Kitty on bill dropped without the rule)', () => {
    for (const [rows, headDefs, csvHeadDefs] of [
        [[nimra(), asha(), ravi()], HEAD_DEFS_RSO, HEAD_DEFS_RSO],
        [[asha(), ravi()], HEAD_DEFS_RSO, HEAD_DEFS_RSO.filter((head) => head.key !== 'kitty_bill')],
        [[manager()], HEAD_DEFS_STAFF, HEAD_DEFS_STAFF],
    ]) {
        const sheet = payoutWorkbookSheets({ rows, headDefs, csvHeadDefs, meta: META }).find((item) => item.name === 'Payout');
        const lines = csvBody(payoutReportCsv({ rows, headDefs: csvHeadDefs, meta: META }).csv).split('\n');
        assert.deepEqual(sheet.columns.map((column) => column.header), parseCsvLine(lines[0]));
        sheet.rows.forEach((cells, index) => {
            assert.deepEqual(cells.map((cell) => (cell === null ? '' : String(cell))), parseCsvLine(lines[index + 1]), `row ${index + 1}`);
        });
        /* Codes stay text (0012 keeps its zeros), money is a number. */
        assert.equal(typeof sheet.rows[0][0], 'string');
        assert.equal(typeof sheet.rows[0][3], 'number');
        assert.equal(sheet.freezeCols, undefined);
    }
    const noBill = payoutWorkbookSheets({ rows: [asha()], headDefs: HEAD_DEFS_RSO, csvHeadDefs: HEAD_DEFS_RSO.filter((head) => head.key !== 'kitty_bill'), meta: META });
    assert.equal(noBill[1].columns.some((column) => column.header === 'Kitty on bill (₹)'), false);
    /* An RSO with no showroom on record reads Unassigned, as in the CSV, on every sheet. */
    const unassigned = sheetsOf([ravi()]);
    assert.equal(unassigned[1].rows[0][2], 'Unassigned');
    assert.equal(sheetNamed(unassigned, 'Kitty').rows[0][2], 'Unassigned');
    assert.equal(sheetNamed(unassigned, 'Kitty on bill').rows[0][2], 'Unassigned');
    /* Each head sheet's head column is the Payout sheet's figure for that person. */
    const all = sheetsOf([nimra(), asha(), ravi()]);
    const payout = sheetNamed(all, 'Payout');
    const payoutOf = (name, header) => payout.rows.find((cells) => cells[1] === name)[headersOf(payout).indexOf(header)];
    for (const [sheetName, label] of [['Diamond', 'Diamond'], ['Antique - PJWS', 'Antique / PJWS'], ['Kitty', 'Kitty'], ['Collection', 'Collection']]) {
        for (const record of recordsOf(sheetNamed(all, sheetName))) {
            assert.equal(record[`${label} incentive (₹)`], payoutOf(record.Name, `${label} (₹)`), `${sheetName} · ${record.Name}`);
        }
    }
});

/* ---------- round 2: each head's slab table (owner 22-Oct-2026, 13:15, Simple English) ---------- */

const tableOf = (view) => view.rows.map((item) => [item.rate, item.amount, item.marker]);

test('Nimra\'s Diamond reads as the owner\'s approved design: the sale, the slab now and why, every slab on this sale with its marker, the next slab', () => {
    const view = payoutHeadWhatIf(nimra(), 'diamond', 'Diamond');
    assert.equal(view.kind, 'month');
    assert.equal(view.valueLine, 'Your Diamond sale: ₹5,43,017');
    assert.equal(view.nowLine, 'You get 0.25% now (store sale below 80%, so 1 slab down)');
    assert.equal(view.amountHeader, 'On this sale');
    assert.deepEqual(tableOf(view), [
        ['0.2%', '₹1,086', ''],
        ['0.25%', '₹1,358', '← you get this now'],
        ['0.3%', '₹1,629', '← if store sale reaches 80%'],
        ['0.35%', '₹1,901', '(top slab)'],
    ]);
    assert.deepEqual(view.rows.map((item) => item.paid), [false, true, false, false]);
    /* Review 22-Oct-2026: the extra ₹23,52,475 reaches the 0.35% slab, but while store sale stays below 80% it is paid
       one slab down: ₹8,686 is 0.3% of ₹28,95,492 (0.35% would be ₹10,134). The line says so in the "You get" words. */
    assert.equal(view.nextLine, 'Next slab: sell ₹23,52,475 more Diamond → Diamond pays ₹8,686 at 0.3% (store sale below 80%, so 1 slab down)');
    assert.equal(Math.round((543017 + 2352475) * 0.3) / 100, 8686.48);
    /* No round 1 words anywhere: no "If reached", no "pays ₹X at Slab Y". */
    assert.doesNotMatch(JSON.stringify(view), /If reached|at Slab|paid today|had reached/);
    const antique = payoutHeadWhatIf(nimra(), 'antique', 'Antique / PJWS');
    assert.equal(antique.valueLine, 'Your Antique / PJWS sale: ₹57,39,261');
    assert.equal(antique.nowLine, 'You get 0.2% now (store sale below 80%, so 1 slab down)');
    assert.deepEqual(tableOf(antique).map((item) => item[2]), ['', '← you get this now', '← if store sale reaches 80%', '(top slab)']);
    /* A pay no slab's rate gives on the value plus the extra (₹21,021 here) is never explained by a guess: no words added. */
    assert.equal(antique.nextLine, 'Next slab: sell ₹12,34,567 more Antique / PJWS → Antique / PJWS pays ₹21,021');
    assert.equal(antique.rows[3].moved, null);
    /* Special tags and Kitty on bill never get one (owner: "special tag jese mt krna"). */
    assert.equal(payoutHeadWhatIf(nimra(), 'kitty_bill', 'Kitty on bill'), null);
    assert.equal(payoutHeadWhatIf(asha(), 'special_other', 'Special (other)'), null);
});

test('Kitty with cycles: only the running cycle gets a table (what adding Kitty does); cycles that are over are left as they are', () => {
    const view = payoutHeadWhatIf(nimra(), 'kitty', 'Kitty');
    assert.equal(view.kind, 'cycles');
    assert.equal(view.running.title, 'P3 · 21–31 Oct · running · Final Value so far ₹0');
    assert.deepEqual([view.running.amountHeader, view.running.addHeader, view.running.thenHeader], ['On this Kitty', 'Add more Kitty', 'Then P3 pays']);
    assert.deepEqual(view.running.rows.map((item) => [item.rate, item.amount, item.marker, item.add, item.then]), [
        ['3%', '₹0', '← you get this now', '', ''],
        ['5%', '₹0', '', '₹20,500', '₹615'],
        ['8.5%', '₹0', '', '₹41,000', '₹2,050'],
        ['10%', '₹0', '(top slab)', '₹61,500', '₹5,228'],
    ]);
    /* Review 22-Oct-2026: every "Then P3 pays" is one slab below its row's rate (₹615 is 3% of ₹20,500, not 5%) while
       collection is below 75%: one line says so. And P1 / P2 are not said to "stay as they are" on the row whose box says
       "P1 and P2 also go up": more Kitty cannot change them, collection can, in the box's words. */
    assert.deepEqual(view.lines, [
        'Collection is below 75%, so P3 pays 1 slab down.',
        'P1 and P2 are over, so more Kitty does not change them.',
        'If collection reaches 75%, P1 and P2 also go up.',
    ]);
    assert.deepEqual(view.running.rows.map((item) => item.moved && [item.moved.no, item.moved.dir, item.moved.n]), [null, [1, 'down', 1], [2, 'down', 1], [3, 'down', 1]]);
    const box = payoutCouldGet(nimra()).lines.find((line) => line.label === 'If collection reaches 75%');
    assert.match(box.sub, /P1 and P2 also go up: collection is checked on the whole month\.$/);
    assert.equal([...view.lines, box.sub].some((line) => /stay as they are|stays as it is/.test(line)), false, 'no line on the row denies what the box says');
    /* No condition lifts a cycle that is over: the plain words stay. */
    const untouched = nimra();
    untouched.what_if.gates = untouched.what_if.gates.filter((gate) => gate.metric !== 'collection');
    assert.deepEqual(payoutHeadWhatIf(untouched, 'kitty', 'Kitty').lines.slice(1), ['P1 and P2 are over, so they stay as they are.']);
    /* P2 running, P3 not started: one cycle over, one to come. */
    const row = nimra();
    const parts = row.what_if.heads[2].parts;
    parts[1].period.running = true;
    parts[2].period = { ...parts[2].period, running: false, not_started: true };
    parts[2].value = null;
    const later = payoutHeadWhatIf(row, 'kitty', 'Kitty');
    assert.equal(later.running.title, 'P2 · 11–20 Oct · running · Final Value so far ₹1,72,000');
    assert.equal(later.running.thenHeader, 'Then P2 pays');
    /* Collection lifts P1 (over) and P2 (running, not "over"): only P1 is named. */
    assert.deepEqual(later.lines, ['P1 is over, so more Kitty does not change it.', 'If collection reaches 75%, P1 also goes up.', 'P3 starts 21 Oct.']);
    const laterPlain = nimra();
    laterPlain.what_if.gates = laterPlain.what_if.gates.filter((gate) => gate.metric !== 'collection');
    Object.assign(laterPlain.what_if.heads[2].parts[1].period, { running: true });
    Object.assign(laterPlain.what_if.heads[2].parts[2], { value: null, period: { ...laterPlain.what_if.heads[2].parts[2].period, running: false, not_started: true } });
    assert.deepEqual(payoutHeadWhatIf(laterPlain, 'kitty', 'Kitty').lines, ['P1 is over, so it stays as it is.', 'P3 starts 21 Oct.']);
    /* Every cycle over while the month still runs: no table, never a forced slab. */
    parts.forEach((part) => { part.period = { ...part.period, running: false, not_started: false }; });
    const allOver = payoutHeadWhatIf(row, 'kitty', 'Kitty');
    assert.equal(allOver.running, null);
    assert.deepEqual(allOver.lines, ['P1, P2 and P3 are over, so more Kitty does not change them.', 'If collection reaches 75%, P1 and P2 also go up.']);
    /* A cycle without flags reads from its dates and the as-of day. */
    parts.forEach((part) => { delete part.period.running; delete part.period.not_started; });
    parts[2].period.from = '2026-10-23';
    assert.deepEqual(payoutHeadWhatIf(row, 'kitty', 'Kitty').lines,
        ['P1 and P2 are over, so more Kitty does not change them.', 'If collection reaches 75%, P1 and P2 also go up.', 'P3 starts 23 Oct.']);
});

test('review 22-Oct-2026: a pay after adding that today\'s conditions keep a slab off is named, up or down, flat or %, and only when the figures prove it', () => {
    const one = (part, notes, shift) => ({
        rso_key: 'X', emp_code: '1', name: 'X', branch_code: 'MMK',
        heads: { sale: { gates: notes, total: part.pay } },
        total: 1000,
        what_if: { as_of: '2026-10-22', running: true, gates: [], combined: [], score: null,
            heads: [{ head: 'sale', basis: 'store_target', measure: 'target', value_kind: 'store_sale', shift, parts: [part] }] },
    });
    /* A flat slab: its pay is its rate, so no "at …", only why. */
    const flat = ladderPart({ value: 9000000, reached: 2, paid: 1, pay: 5000, slabs: [[1, 0, 5000], [2, 80, 10000], [3, 100, 15000]],
        perSlab: (no) => (no === 3 ? { more: 1000000, pays_after: 10000 } : {}) });
    flat.slabs.forEach((slab) => { slab.rate_type = 'flat'; slab.pay_on_value = slab.rate; });
    const sale = payoutHeadWhatIf(one(flat, ['store sale < 80%'], { down: 1, up: 0 }), 'sale', 'Sale');
    assert.equal(sale.nextLine, 'Next slab: MMK sells ₹10,00,000 more → Sale pays ₹10,000 (store sale below 80%, so 1 slab down)');
    assert.deepEqual([sale.rows[2].marker, sale.rows[2].moved.dir, sale.rows[2].moved.at], ['(top slab)', 'down', '']);
    /* An up condition met today: the extra is paid a slab higher than the slab it reaches. */
    const upPart = ladderPart({ value: 500000, reached: 1, paid: 2, pay: 1000, slabs: [[1, 0, 0.1], [2, 80, 0.2], [3, 90, 0.3], [4, 100, 0.4]],
        perSlab: (no) => (no === 3 ? { more: 100000, pays_after: 2400 } : no === 4 ? { more: 200000, pays_after: 2800 } : {}) });
    const up = payoutHeadWhatIf(one(upPart, ['collection ≥ 100% ↑1'], { down: 0, up: 1 }), 'sale', 'Sale');
    assert.equal(up.nextLine, 'Next slab: MMK sells ₹1,00,000 more → Sale pays ₹2,400 at 0.4% (collection reached 100%, so 1 slab up)');
    /* The top slab is clamped: ₹2,800 is 0.4% of ₹7,00,000, the slab itself, so no words. */
    assert.equal(up.rows[3].moved, null);
    assert.equal(up.rows[3].marker, '(top slab)');
    /* No condition note the page can read: the reason still names "a condition", never a made-up one. */
    const unread = payoutHeadWhatIf(one(flat, [], { down: 1, up: 0 }), 'sale', 'Sale');
    assert.equal(unread.nextLine, 'Next slab: MMK sells ₹10,00,000 more → Sale pays ₹10,000 (a condition not met, so 1 slab down)');
    /* A pay that no slab's rate gives (a cut, a carry): nothing is added. */
    const odd = ladderPart({ value: 500000, reached: 1, paid: 1, pay: 500, slabs: [[1, 0, 0.1], [2, 80, 0.2]],
        perSlab: (no) => (no === 2 ? { more: 100000, pays_after: 777 } : {}) });
    assert.equal(payoutHeadWhatIf(one(odd, ['store sale < 80%'], { down: 1, up: 0 }), 'sale', 'Sale').nextLine, 'Next slab: MMK sells ₹1,00,000 more → Sale pays ₹777');
});

test('the staff Sale head on a flat ladder and the store-share Diamond read in the showroom\'s words', () => {
    const sale = payoutHeadWhatIf(manager(), 'sale', 'Sale');
    assert.equal(sale.valueLine, 'MMK sale: ₹9,40,44,430');
    assert.equal(sale.nowLine, 'You get ₹5,000 now');
    assert.equal(sale.amountHeader, 'On the store\'s sale');
    assert.deepEqual(tableOf(sale), [['₹5,000', '₹5,000', '← you get this now'], ['₹10,000', '₹10,000', '(top slab)']]);
    assert.equal(sale.nextLine, 'Next slab: MMK sells ₹2,29,55,570 more → Sale pays ₹10,000');
    const diamond = payoutHeadWhatIf(manager(), 'diamond', 'Diamond');
    assert.equal(diamond.valueLine, 'MMK Diamond sale: ₹72,87,216');
    /* The staff gate note "store sale < 80%" names the condition. */
    assert.equal(diamond.nowLine, 'You get 0.1% now (store sale below 80%, so 1 slab down)');
    assert.deepEqual(tableOf(diamond), [['0.1%', '₹7,287', '← you get this now'], ['0.2%', '₹14,574', '← if store sale reaches 80% (top slab)']]);
    /* No slab within reach by adding, and not on the top slab: no next line. */
    assert.equal(diamond.nextLine, '');
    /* A head the server sent no ladder for shows nothing new. */
    assert.equal(payoutHeadWhatIf(manager(), 'antique', 'Antique / PJWS'), null);
    /* The staff Kitty is on the store's Kitty net. */
    const row = manager();
    row.what_if.heads.push({ head: 'kitty', basis: 'store_target', measure: 'target', value_kind: 'store_kitty_net', shift: { down: 0, up: 0 },
        parts: [ladderPart({ value: 271000, reached: 1, paid: 1, pay: 2710, slabs: [[1, 0, 1], [2, 100, 2]],
            perSlab: (no) => (no === 2 ? { more: 525000, pays_after: 6920 } : {}) })] });
    const kitty = payoutHeadWhatIf(row, 'kitty', 'Kitty');
    assert.deepEqual([kitty.valueLine, kitty.amountHeader, kitty.nextLine],
        ['MMK Kitty net: ₹2,71,000', 'On the store\'s Kitty', 'Next slab: MMK adds ₹5,25,000 more Kitty → Kitty pays ₹6,920']);
});

test('"You get … now" and "Next slab" in every case: an up condition, two conditions, no slab, below zero, the top slab, a flat slab', () => {
    const one = (part, extra = {}) => ({
        rso_key: 'X', emp_code: '1', name: 'X', branch_code: 'QA1',
        heads: { collection: { gates: extra.notes || [], total: part.pay } },
        total: 1000,
        what_if: { as_of: '2026-10-22', running: true, gates: extra.gates || [], combined: extra.combined || [], score: null,
            heads: [{ head: 'collection', basis: 'collection', measure: 'target', value_kind: 'collection', shift: extra.shift || { down: 0, up: 0 }, parts: [part] }] },
    });
    const slabs = [[1, 0, 0.1], [2, 80, 0.2], [3, 100, 0.3]];
    const up = payoutHeadWhatIf(one(ladderPart({ value: 500000, reached: 2, paid: 3, pay: 1500, slabs }), {
        notes: ['collection ≥ 100% ↑1'], shift: { down: 0, up: 1 } }), 'collection', 'Collection');
    assert.equal(up.valueLine, 'Your collection: ₹5,00,000');
    assert.equal(up.nowLine, 'You get 0.3% now (collection reached 100%, so 1 slab up)');
    assert.equal(up.nextLine, 'You are on the top slab.');
    assert.equal(up.rows[2].marker, '← you get this now (top slab)');
    const two = payoutHeadWhatIf(one(ladderPart({ value: 500000, reached: 3, paid: 1, pay: 500, slabs }), {
        notes: ['store_total_sale < 80%', 'kitty_vs_store_kitty < 80%'], shift: { down: 2, up: 0 } }), 'collection', 'Collection');
    assert.equal(two.nowLine, 'You get 0.1% now (store sale below 80% and showroom Kitty below 80%, so 2 slabs down)');
    const none = payoutHeadWhatIf(one(ladderPart({ value: 0, reached: null, paid: null, pay: 0, slabs: [[1, 50, 0.1], [2, 100, 0.2]],
        perSlab: (no) => ({ more: no * 1000, pays_after: no * 10 }) })), 'collection', 'Collection');
    assert.equal(none.nowLine, 'You get no slab yet');
    assert.equal(none.nextLine, 'Next slab: collect ₹1,000 more → Collection pays ₹10');
    assert.deepEqual(none.rows.map((item) => item.marker), ['', '(top slab)']);
    const below = payoutHeadWhatIf(one(ladderPart({ value: -6000, reached: null, paid: null, pay: 0, slabs })), 'collection', 'Collection');
    assert.equal(below.valueLine, 'Your collection: −₹6,000');
    assert.equal(below.nowLine, 'Below zero, so no slab pays now');
    assert.deepEqual(below.rows.map((item) => item.amount), ['—', '—', '—']);
    /* A slab the extra brings within reach but that pays no more than today is skipped for the next line. */
    const flat = asha().what_if.heads[0];
    const view = payoutHeadWhatIf(asha(), 'diamond', 'Diamond');
    assert.equal(view.nowLine, 'You get 0.5% now');
    assert.deepEqual(tableOf(view), [['0.25%', '₹4,000', ''], ['0.5%', '₹8,000', '← you get this now'], ['₹2,000', '₹2,000', '(top slab)']]);
    assert.equal(flat.parts[0].slabs[2].more, 150000);
    assert.equal(view.nextLine, '');
});

/* ---------- round 2: "What you could get" ---------- */

const boxOf = (row) => payoutCouldGet(row).lines.map((line) => [line.label, line.amount, line.gainText, line.sub]);

test('"What you could get" reads as the owner\'s approved box: now, each condition, both, every top slab, each higher score, top + best', () => {
    const box = payoutCouldGet(nimraScored());
    assert.equal(box.nowText, '₹36,071');
    assert.deepEqual(boxOf(nimraScored()), [
        ['If store sale reaches 80%', '₹39,212', '(+₹3,141)', 'MMK needs ₹99,55,570 more sale.'],
        ['If collection reaches 75%', '₹40,136', '(+₹4,065)', 'You need ₹75,000 more collection. P1 and P2 also go up: collection is checked on the whole month.'],
        ['If both are met', '₹43,277', '(+₹7,206)', ''],
        ['If every head reaches its top slab', '₹46,418', '(+₹10,347)', ''],
        ['If score reaches 101% (payout 110%)', '₹39,678', '(+₹3,607)', ''],
        ['If score reaches 125% (payout 120%)', '₹43,285', '(+₹7,214)', ''],
        ['Top slab everywhere + best score', '₹55,702', '(+₹19,631)', ''],
    ]);
    /* Every gain adds up on screen: the line's whole rupees less "Now"'s. */
    for (const line of box.lines) assert.equal(line.gain, line.total - box.now);
    /* Unscored: no score lines, no best score. */
    assert.deepEqual(boxOf(nimra()).map((line) => line[0]),
        ['If store sale reaches 80%', 'If collection reaches 75%', 'If both are met', 'If every head reaches its top slab']);
    /* Staff: one condition, so no "both". */
    assert.deepEqual(boxOf(manager()), [['If store sale reaches 80%', '₹36,189', '(+₹7,287)', 'MMK needs ₹99,55,570 more sale.']]);
    /* An up condition, the score tiers above today's only, a top slab that pays less (a minus gain), a gain of 0 with no bracket. */
    const row = asha();
    row.what_if.combined[0].total_to = 12000;
    row.what_if.gates[0].total_to = 13761.2;
    assert.deepEqual(boxOf(row), [
        ['If showroom Kitty reaches 110%', '₹13,761', '', 'QA1 needs ₹25,000 more Kitty.'],
        ['If every head reaches its top slab', '₹12,000', '(−₹1,761)', ''],
        ['If score reaches 90.1% (payout 100%)', '₹15,290', '(+₹1,529)', ''],
        ['If score reaches 101% (payout 120%)', '₹18,348', '(+₹4,587)', ''],
        ['Top slab everywhere + best score', '₹24,000', '(+₹10,239)', ''],
    ]);
    /* A negative incentive is kept in full at every score (owner 1-Oct-2026): no score lines. */
    row.what_if.score.negative = true;
    assert.equal(boxOf(row).some((line) => line[0].startsWith('If score')), false);
    /* Nothing besides "Now": no box. */
    assert.equal(payoutCouldGet({ ...manager(), what_if: { ...manager().what_if, gates: [], combined: [] } }), null);
});

test('three conditions: "If all 3 are met", and a head two of them move is marked "← if all conditions are met"', () => {
    const row = nimra();
    const diamondTo = (slab, to) => ({ head: 'diamond', period_no: null, from: 1357.54, to, slab_from: 2, slab_to: slab, rate_from: 0.25, rate_to: [0, 0.2, 0.25, 0.3, 0.35][slab] });
    row.what_if.gates.push({ metric: 'kitty_vs_store_kitty', category: null, dir: 'down', threshold_pct: 80, now_pct: 70, showrooms: ['MMK'], more: 120000,
        changes: [diamondTo(3, 1629.05)], base_from: NIMRA_TOTAL, base_to: 36342.57, total_from: NIMRA_TOTAL, total_to: 36342.57, gain: 271.51 });
    row.what_if.combined[0].changes = [diamondTo(4, 1900.56), ...row.what_if.combined[0].changes.slice(1)];
    assert.deepEqual(boxOf(row).slice(2, 4), [
        ['If showroom Kitty reaches 80%', '₹36,343', '(+₹272)', 'MMK needs ₹1,20,000 more Kitty.'],
        ['If all 3 are met', '₹43,277', '(+₹7,206)', ''],
    ]);
    assert.deepEqual(payoutHeadWhatIf(row, 'diamond', 'Diamond').rows.map((item) => item.marker),
        ['', '← you get this now', '', '← if all conditions are met (top slab)']);
    /* Antique is moved by one condition only: that condition's words. */
    assert.equal(payoutHeadWhatIf(row, 'antique', 'Antique / PJWS').rows[2].marker, '← if store sale reaches 80%');
    const sheets = sheetsOf([row]);
    assert.deepEqual(sheetNamed(sheets, 'What you could get').columns.slice(4).map((column) => column.header), ['If store sale reaches 80% (₹)', 'If collection reaches 75% (₹)',
        'If showroom Kitty reaches 80% (₹)', 'If all conditions are met (₹)', 'If every head reaches its top slab (₹)']);
    /* Round 3: each condition that moves Diamond is a column of the Diamond sheet, the Diamond incentive then; Antique only has its one. */
    assert.deepEqual(headersOf(sheetNamed(sheets, 'Diamond')).filter((header) => header.startsWith('If ')), ['If store sale reaches 80% (₹)', 'If showroom Kitty reaches 80% (₹)']);
    const nimraDiamond = recordOf(sheetNamed(sheets, 'Diamond'), 'Nimra');
    assert.deepEqual([nimraDiamond['If store sale reaches 80% (₹)'], nimraDiamond['If showroom Kitty reaches 80% (₹)']], [1629, 1629]);
    assert.deepEqual(headersOf(sheetNamed(sheets, 'Antique - PJWS')).filter((header) => header.startsWith('If ')), ['If store sale reaches 80% (₹)']);
});

test('the condition words: every metric, pooled showrooms, a store category, an up condition, a metric the page does not know', () => {
    assert.equal(payoutGateLabel({ metric: 'store_total_sale', threshold_pct: 80 }), 'If store sale reaches 80%');
    assert.equal(payoutGateLabel({ metric: 'store_sale_80', threshold_pct: 80 }), 'If store sale reaches 80%');
    assert.equal(payoutGateLabel({ metric: 'collection', threshold_pct: 75 }), 'If collection reaches 75%');
    assert.equal(payoutGateLabel({ metric: 'kitty_vs_store_kitty', dir: 'up', threshold_pct: 110 }), 'If showroom Kitty reaches 110%');
    assert.equal(payoutGateLabel({ metric: 'store_category_sale', category: 'diamond', threshold_pct: 80 }), 'If store Diamond sale reaches 80%');
    assert.equal(payoutGateLabel({ metric: 'store_gold_sale', threshold_pct: 60 }), 'If store gold sale reaches 60%');
    assert.equal(payoutGateNeedsText({ metric: 'store_total_sale', showrooms: ['QA1', 'QA2'], more: 1000 }), 'QA1 + QA2 needs ₹1,000 more sale.');
    assert.equal(payoutGateNeedsText({ metric: 'store_category_sale', category: 'antique', showrooms: ['MMK'], more: 5000 }), 'MMK needs ₹5,000 more Antique sale.');
    assert.equal(payoutGateNeedsText({ metric: 'collection', showrooms: null, more: 75000 }), 'You need ₹75,000 more collection.');
    assert.equal(payoutGateNeedsText({ metric: 'store_gold_sale', showrooms: ['MMK'], more: 10 }), 'MMK needs ₹10 more.');
    /* A month over (or a cycle over) sends no "more": no sub-line. */
    assert.equal(payoutGateNeedsText({ metric: 'collection', more: null }), '');
});

/* ---------- round 2: only while the month is running ---------- */

test('a month that is over shows no what-if, on the page and in the file; a finalized month, a scorecard not read and a row without one say why', () => {
    const past = nimra();
    past.what_if.running = false;
    assert.equal(payoutLiveWhatIf(past), null);
    assert.equal(payoutHeadWhatIf(past, 'diamond', 'Diamond'), null);
    assert.equal(payoutCouldGet(past), null);
    const over = sheetsOf([past]);
    assert.deepEqual(sheetNamed(over, 'What you could get').rows, [[PAYOUT_MONTH_OVER_TEXT]]);
    assert.equal(sheetNamed(over, 'What you could get').top, undefined);
    assert.equal(PAYOUT_MONTH_OVER_TEXT, 'This month is over, so there is nothing more to reach.');
    /* Round 3: every head sheet keeps the month's figures, has no possibility column and ONE top row saying why. */
    for (const name of ['Diamond', 'Antique - PJWS', 'Kitty']) {
        const sheet = sheetNamed(over, name);
        assert.deepEqual(sheet.top, [['This month is over, so there are no possibility columns.']], name);
        assert.equal(headersOf(sheet).some((header) => /^(At |If |Next slab|P\d next slab)/.test(header)), false, name);
    }
    assert.deepEqual(headersOf(sheetNamed(over, 'Diamond')).slice(-4), ['Condition', 'Slab now', 'Slab pay (₹)', 'Diamond incentive (₹)']);
    /* The slab now comes from the head itself when there is no what-if. */
    assert.deepEqual(sheetNamed(over, 'Diamond').rows[0].slice(-3), ['0.25%', 1358, 1358]);
    /* Kitty on bill has no possibility, so no top row there. */
    assert.equal(sheetNamed(over, 'Kitty on bill').top, undefined);
    /* The server sends no key for a month over: the page says the month is over. It is said first, before "finalized". */
    const snapshot = [{ ...nimra(), what_if: undefined }, { ...asha(), what_if: undefined }];
    assert.equal(payoutWhatIfMissingText({ rows: snapshot, monthOver: true, finalized: true, canViewLive: true }), PAYOUT_MONTH_OVER_TEXT);
    assert.equal(payoutPossibilityMissingText({ rows: snapshot, monthOver: true, finalized: true, canViewLive: true }), 'This month is over, so there are no possibility columns.');
    const overSnapshot = sheetsOf(snapshot, { monthOver: true });
    assert.deepEqual(sheetNamed(overSnapshot, 'What you could get').rows, [[PAYOUT_MONTH_OVER_TEXT]]);
    assert.deepEqual(sheetNamed(overSnapshot, 'Collection').top, [['This month is over, so there are no possibility columns.']]);
    /* Finalized while the month runs: only an admin has "View live", so only the admin's file points there. */
    const finalized = sheetsOf(snapshot, { finalized: true, canViewLive: true });
    assert.deepEqual(sheetNamed(finalized, 'What you could get').rows, [['Worked out on live figures only: use View live on the page.']]);
    for (const name of ['Diamond', 'Kitty', 'Scoring']) {
        assert.deepEqual(sheetNamed(finalized, name).top, [['Possibility columns are worked out on live figures only: use View live on the page.']], name);
    }
    const notAdmin = sheetsOf(snapshot, { finalized: true });
    assert.deepEqual(sheetNamed(notAdmin, 'What you could get').rows, [['Worked out on live figures only, and this month is finalized.']]);
    assert.deepEqual(sheetNamed(notAdmin, 'Diamond').top, [['Possibility columns are worked out on live figures only, and this month is finalized.']]);
    /* A finalized snapshot still lists every figure it has: Asha's own target, her special-tag sale, the slab now, the pay.
       No "Slab paid on" (that is the what-if's own figure, and a snapshot has none). */
    assert.deepEqual(recordOf(sheetNamed(notAdmin, 'Diamond'), 'Asha'), { 'Emp Code': '0012', Name: 'Asha', Showroom: 'QA1', 'Target (₹)': 1500000,
        'Achieved (₹)': 1650000, 'Ach %': 110, 'Special tag sale (₹)': 50000, 'Slab now': '0.5%', 'Slab pay (₹)': 8000, 'Tag bonus (₹)': 450,
        'Special tags (₹)': 1200, 'Diamond incentive (₹)': 9650 });
    assert.equal(headersOf(sheetNamed(notAdmin, 'Diamond')).includes('Slab paid on (₹)'), false);
    assert.equal(payoutWhatIfMissingText({ rows: [{ ...asha(), what_if: undefined, scoring_unavailable: true }] }),
        'The scorecard could not be read, so nothing is worked out for this month. Refresh to try again.');
    assert.equal(payoutPossibilityMissingText({ rows: [{ ...asha(), what_if: undefined, scoring_unavailable: true }] }),
        'The scorecard could not be read, so no possibility is worked out. Refresh to try again.');
    assert.equal(payoutWhatIfMissingText({ rows: snapshot }), 'Not worked out for this payout. Refresh to try again.');
    assert.equal(payoutPossibilityMissingText({ rows: snapshot }), 'Possibility columns are not worked out for this payout. Refresh to try again.');
    assert.equal(payoutPossibilityMissingText({ rows: [nimra()] }), null);
    /* One row without its what-if beside one with: that person's line says why, and the row shows nothing new. */
    assert.equal(payoutHeadWhatIf(ravi(), 'kitty', 'Kitty'), null);
    assert.equal(payoutCouldGet(ravi()), null);
    /* Review 22-Oct-2026: plain words, no "re-checked to the paisa" or "slab-based head". */
    const mixed = sheetsOf([nimra(), ravi()]);
    for (const sheet of mixed.slice(2)) {
        assert.equal([...(sheet.top || []), ...sheet.rows].flat().some((cell) => /paisa|re-checked|slab-based/.test(String(cell ?? ''))), false, sheet.name);
    }
    assert.deepEqual(sheetNamed(mixed, 'What you could get').rows.at(-1), ['0300', 'Ravi', 'Unassigned', 'Not worked out for this person.']);
    /* Round 3: a head sheet where someone's possibility is blank says so in its one top row. */
    assert.deepEqual(sheetNamed(mixed, 'Kitty').top, [[PAYOUT_POSSIBILITY_BLANK_TEXT]]);
    assert.equal(sheetNamed(mixed, 'Diamond').top, undefined, 'Ravi has no Diamond head, so everyone on the Diamond sheet has a what-if');
    const page = fs.readFileSync(new URL('../src/pages/targets/RsoIncentivePayout.jsx', import.meta.url), 'utf8');
    assert.match(page, /\{isAdmin && data\?\.finalized && <Button label=\{\s*live \? 'View saved' : 'View live'\}/);
    assert.match(page, /finalized: Boolean\(data\?\.finalized && !live\), canViewLive: isAdmin, monthOver: month < currentMonth\(\) \}\)/);
});

/* ---------- round 2: "What you could get" sheet (unchanged in round 3) ---------- */

test('"What you could get" sheet: the note and the as-of day on top, Now and one column per box line, one row per person, whole rupees, blanks', () => {
    const sheet = sheetNamed(sheetsOf([nimraScored(), asha()]), 'What you could get');
    assert.deepEqual(sheet.top, [[PAYOUT_WHAT_IF_NOTE], ['As of 22 Oct 2026']]);
    assert.equal(PAYOUT_WHAT_IF_NOTE, 'Figures use today\'s sales. Special tags and Kitty on bill are paid as shown.');
    assert.deepEqual(sheet.columns.map((column) => column.header), ['Emp Code', 'Name', 'Showroom', 'Now (₹)',
        'If store sale reaches 80% (₹)', 'If collection reaches 75% (₹)', 'If showroom Kitty reaches 110% (₹)',
        'If all conditions are met (₹)', 'If every head reaches its top slab (₹)',
        'If score reaches 90.1% (payout 100%) (₹)', 'If score reaches 101% (payout 110%) (₹)', 'If score reaches 101% (payout 120%) (₹)',
        'If score reaches 125% (payout 120%) (₹)', 'Top slab everywhere + best score (₹)']);
    assert.deepEqual(sheet.rows, [
        ['0255', 'Nimra', 'MMK', 36071, 39212, 40136, null, 43277, 46418, null, 39678, null, 43285, 55702],
        ['0012', 'Asha', 'QA1', 13761, null, null, 14751, null, 18000, 15290, null, 18348, null, 24000],
    ]);
    assert.equal(sheet.columns.slice(3).every((column) => column.type === 'money'), true);
    assert.equal(sheet.freezeCols, undefined);
});

/* ---------- round 3: one sheet per head, column-wise (owner 22-Oct-2026, 14:55–15:00) ---------- */

test('Diamond sheet, showroom share: the showroom figures, the condition, the slab now, then every slab on today\'s sale, the condition met and the next slab', () => {
    const sheet = sheetNamed(sheetsOf([nimra()]), 'Diamond');
    assert.deepEqual(headersOf(sheet), ['Emp Code', 'Name', 'Showroom',
        'Showroom Diamond sale (₹)', 'Showroom total sale (₹)', 'Showroom share %', 'Own sale (₹)',
        'Condition', 'Slab now', 'Slab pay (₹)', 'Diamond incentive (₹)',
        'At 0.2% (₹)', 'At 0.25% (₹)', 'At 0.3% (₹)', 'At 0.35% (₹)', 'If store sale reaches 80% (₹)', 'Next slab: sell more (₹)', 'Next slab: paid at',
        'Next slab: you get (₹)']);
    assert.deepEqual(sheet.rows, [['0255', 'Nimra', 'MMK', 7287216, 94044430, 7.74, 543017, 'Store sale below 80% → 1 slab down', '0.25%', 1358, 1358,
        1086, 1358, 1629, 1901, 1629, 2352475, '0.3% (1 slab down)', 8686]]);
    /* Numbers as numbers, % as a number with % in the header, the slab rate and the condition as words. */
    const types = Object.fromEntries(sheet.columns.map((column) => [column.header, column.type]));
    assert.deepEqual([types['Own sale (₹)'], types['Showroom share %'], types['Slab now'], types.Condition, types['At 0.3% (₹)']], ['money', 'pct', 'text', 'text', 'money']);
    /* "At …" is each slab's own rate on today's sale (pay_on_value), the same figures as the page's slab table. */
    const part = nimra().what_if.heads[0].parts[0];
    assert.deepEqual(sheet.rows[0].slice(11, 15), part.slabs.map((slab) => Math.round(slab.pay_on_value)));
    assert.deepEqual(payoutHeadWhatIf(nimra(), 'diamond', 'Diamond').rows.map((item) => item.amount), ['₹1,086', '₹1,358', '₹1,629', '₹1,901']);
    /* "If store sale reaches 80%" is the Diamond incentive then: today's ₹1,357.54 plus that condition's change (₹1,357.54 →
       ₹1,629.05; Nimra has no tag bonus or special tags). The next slab is the page's line, the rate it is paid at too:
       review 22-Oct-2026, beside "At 0.35%" a bare ₹8,686 read as that slab's pay. */
    assert.equal(nimra().what_if.gates[0].changes[0].to, 1629.05);
    assert.equal(payoutHeadWhatIf(nimra(), 'diamond', 'Diamond').nextLine,
        'Next slab: sell ₹23,52,475 more Diamond → Diamond pays ₹8,686 at 0.3% (store sale below 80%, so 1 slab down)');
    assert.equal(sheet.top, undefined, 'everyone has a live what-if: no top row');
    /* The owner's live October row (22-Oct-2026, 14:55): share 7.93% of Diamond ₹75,33,345 in a total sale of ₹9,49,62,207. */
    const live = nimra();
    Object.assign(live.heads.diamond, { share_pct: 7.93, share_actual: 7533345, share_total: 94962207 });
    assert.deepEqual(sheetNamed(sheetsOf([live]), 'Diamond').rows[0].slice(3, 7), [7533345, 94962207, 7.93, 543017]);
    /* Antique / PJWS: its own sheet, the same columns in its name. */
    const antique = sheetNamed(sheetsOf([nimra()]), 'Antique - PJWS');
    assert.deepEqual(headersOf(antique).slice(3, 11), ['Showroom Antique / PJWS sale (₹)', 'Showroom total sale (₹)', 'Showroom share %', 'Own sale (₹)',
        'Condition', 'Slab now', 'Slab pay (₹)', 'Antique / PJWS incentive (₹)']);
    assert.deepEqual(antique.rows[0].slice(3, 11), [27808941, 94044430, 29.57, 5739261, 'Store sale below 80% → 1 slab down', '0.2%', 11479, 11479]);
    assert.deepEqual(antique.rows[0].slice(11), [8609, 11479, 14348, 17218, 14348, 1234567, 21021]);
});

test('Diamond sheet, own target: Target / Achieved / Ach %, Slab pay + Tag bonus + Special tags = the head, a flat slab named by its threshold; both bases side by side', () => {
    const sheet = sheetNamed(sheetsOf([asha()]), 'Diamond');
    assert.deepEqual(headersOf(sheet), ['Emp Code', 'Name', 'Showroom', 'Target (₹)', 'Achieved (₹)', 'Ach %', 'Special tag sale (₹)', 'Slab paid on (₹)',
        'Condition', 'Slab now', 'Slab pay (₹)', 'Tag bonus (₹)', 'Special tags (₹)', 'Diamond incentive (₹)',
        'At 0.25% (₹)', 'At 0.5% (₹)', 'At ≥ 120% (₹)', 'Next slab: sell more (₹)', 'Next slab: you get (₹)']);
    /* No condition today: blank, never a made-up word. The flat slab pays ₹2,000 on any sale. The ₹2,000 slab pays less
       than today's 0.5%, so it is not "the next slab" (as on the page): blank, and no "paid at" column for nobody.
       Review 22-Oct-2026: the slabs pay on the sale less the special-tag sale (₹16,50,000 − ₹50,000), so "At 0.5%" is
       0.5% of "Slab paid on" (the page's "Your Diamond sale"), not of "Achieved". */
    assert.deepEqual(sheet.rows, [['0012', 'Asha', 'QA1', 1500000, 1650000, 110, 50000, 1600000, null, '0.5%', 8000, 450, 1200, 9650, 4000, 8000, 2000, null, null]]);
    const ashaDiamond = recordOf(sheet, 'Asha');
    assert.equal(ashaDiamond['At 0.5% (₹)'], ashaDiamond['Slab paid on (₹)'] * 0.5 / 100);
    assert.equal(ashaDiamond['Slab paid on (₹)'], ashaDiamond['Achieved (₹)'] - ashaDiamond['Special tag sale (₹)']);
    assert.equal(payoutHeadWhatIf(asha(), 'diamond', 'Diamond').valueLine, 'Your Diamond sale: ₹16,00,000');
    /* Slab pay + Tag bonus + Special tags = the head total, on every row of every Diamond / Antique sheet. */
    const all = sheetsOf([nimra(), asha(), ravi()]);
    for (const [name, label] of [['Diamond', 'Diamond'], ['Antique - PJWS', 'Antique / PJWS']]) {
        for (const record of recordsOf(sheetNamed(all, name))) {
            assert.equal((record['Slab pay (₹)'] ?? 0) + (record['Tag bonus (₹)'] ?? 0) + (record['Special tags (₹)'] ?? 0), record[`${label} incentive (₹)`], `${name} · ${record.Name}`);
        }
    }
    /* No one with a tag bonus or a special tag: no such column. */
    assert.equal(headersOf(sheetNamed(sheetsOf([nimra()]), 'Diamond')).some((header) => /Tag bonus|Special/.test(header)), false);
    /* Both bases in one download (a guard: a month picks one): both groups, each person blank in the other's; two slabs at one
       rate on different ladders are told apart by their threshold. */
    const both = sheetNamed(all, 'Diamond');
    assert.deepEqual(headersOf(both).slice(3, 10), ['Target (₹)', 'Achieved (₹)', 'Ach %', 'Showroom Diamond sale (₹)', 'Showroom total sale (₹)', 'Showroom share %', 'Own sale (₹)']);
    assert.equal(recordOf(both, 'Nimra')['Target (₹)'], undefined);
    assert.equal(recordOf(both, 'Asha')['Own sale (₹)'], undefined);
    assert.deepEqual(headersOf(both).filter((header) => header.startsWith('At ')),
        ['At 0.2% (₹)', 'At 0.25% from 0% (₹)', 'At 0.25% from 5% (₹)', 'At 0.3% (₹)', 'At 0.35% (₹)', 'At 0.5% (₹)', 'At ≥ 120% (₹)']);
    assert.deepEqual([recordOf(both, 'Nimra')['At 0.25% from 5% (₹)'], recordOf(both, 'Asha')['At 0.25% from 0% (₹)']], [1358, 4000]);
    /* Ravi has no Diamond line: left out of the sheet (the Payout sheet still lists everyone). */
    assert.deepEqual(recordsOf(both).map((record) => record.Name), ['Nimra', 'Asha']);
    assert.equal(sheetNamed(all, 'Payout').rows.length, 3);
    /* Nimra sold no special tag and her slabs pay on her own sale: neither column on her own sheet. */
    assert.equal(headersOf(sheetNamed(sheetsOf([nimra()]), 'Diamond')).some((header) => /Special tag sale|Slab paid on/.test(header)), false);
});

test('review 22-Oct-2026: "If {condition} reaches" is the head\'s incentive then — a tag bonus that moves with the slab counts, special tags stay', () => {
    /* Asha: slab ₹8,000 + tag bonus ₹450 + special tags ₹1,200 = Diamond ₹9,650; store sale below 80% keeps her a slab down.
       Store sale at 80% lifts the slab to ₹9,600 and the tag bonus to ₹900: Diamond then ₹9,650 + ₹1,600 + ₹450 = ₹11,700.
       Read as the slab pay alone (₹9,600) it looked like meeting the condition LOWERED her Diamond. */
    const row = asha();
    Object.assign(row.heads.diamond, { gates: ['store_total_sale < 80%'], slab_down: 1 });
    row.what_if.heads[0].shift = { down: 1, up: 0 };
    row.what_if.gates.push({ metric: 'store_total_sale', category: null, dir: 'down', threshold_pct: 80, now_pct: 70, showrooms: ['QA1'], more: 100000,
        changes: [{ head: 'diamond', period_no: null, from: 8000, to: 9600, slab_from: 2, slab_to: 3, rate_from: 0.5, rate_to: 0.6, bonus_from: 450, bonus_to: 900 }],
        base_from: 15290, base_to: 17340, total_from: 13761, total_to: 15606, gain: 1845 });
    const diamond = recordOf(sheetNamed(sheetsOf([row]), 'Diamond'), 'Asha');
    assert.deepEqual([diamond['Diamond incentive (₹)'], diamond['If store sale reaches 80% (₹)']], [9650, 11700]);
    assert.ok(diamond['If store sale reaches 80% (₹)'] > diamond['Diamond incentive (₹)']);
    /* A condition the person has that does not move this head (Asha's showroom Kitty moves her Kitty only), beside someone
       whose Diamond it moves: today's head for her, never a lower slab pay. */
    const second = asha();
    Object.assign(second, { emp_code: '0013', name: 'Asha 2' });
    second.what_if.gates[0].changes = [{ head: 'diamond', period_no: null, from: 8000, to: 9600, slab_from: 2, slab_to: 3, rate_from: 0.5, rate_to: 0.6 }];
    const both = sheetNamed(sheetsOf([asha(), second]), 'Diamond');
    assert.deepEqual(recordsOf(both).map((record) => record['If showroom Kitty reaches 110% (₹)']), [9650, 11250]);
    /* Staff heads have no tag bonus: the head then is the slab pay then, as before (₹7,287.22 → ₹14,574.43). */
    assert.equal(recordOf(sheetNamed(staffSheetsOf([manager()]), 'Diamond'), 'Manager MMK')['If store sale reaches 80% (₹)'], 14574);
});

test('review 22-Oct-2026: Slab now — an RSO flat slab reads ₹, a slab the row cannot tell is left out (Collection, one-cycle Kitty) or "Not known"', () => {
    /* An RSO head on a flat ₹2,000 slab sends slab_rate 2000 and no rate type; a month that is over has no what-if. */
    const flat = asha();
    delete flat.what_if;
    Object.assign(flat.heads.diamond, { slab_rate: 2000, slab_pay: 2000, total: 3650, achievement_pct: 125, actual: 1875000 });
    assert.equal(recordOf(sheetNamed(sheetsOf([flat], { monthOver: true }), 'Diamond'), 'Asha')['Slab now'], '₹2,000');
    /* The showroom-share head (slab_no sent) the same; a % slab is still a %. */
    const shareFlat = nimra();
    delete shareFlat.what_if;
    Object.assign(shareFlat.heads.diamond, { slab_rate: 1500, slab_pay: 1500, total: 1500 });
    assert.equal(recordOf(sheetNamed(sheetsOf([shareFlat], { monthOver: true }), 'Diamond'), 'Nimra')['Slab now'], '₹1,500');
    assert.equal(recordOf(sheetNamed(sheetsOf([{ ...nimra(), what_if: undefined }], { monthOver: true }), 'Diamond'), 'Nimra')['Slab now'], '0.25%');
    /* A sale of ₹100 at 3% pays ₹3, the same as a flat ₹3 slab: the two cannot be told apart, so the slab is not guessed. */
    const tiny = asha();
    delete tiny.what_if;
    Object.assign(tiny.heads.diamond, { actual: 100, special_sale: 0, slab_rate: 3, slab_pay: 3, tag_bonus_pay: 0, special_pay: 0, total: 3 });
    const tinySheet = sheetNamed(sheetsOf([tiny], { monthOver: true }), 'Diamond');
    assert.equal(headersOf(tinySheet).includes('Slab now'), false, 'nobody\'s slab known: no column');
    /* The engine's Collection head and one-cycle Kitty head carry no slab: in a finalized month (no what-if) their slab is not
       known, so the column is left out, never a blank that reads "no slab" beside ₹1,140. */
    const mansi = { rso_key: 'PRA:0412', emp_code: '0412', name: 'Mansi', branch_code: 'PRA', branch_id: 7,
        heads: {
            kitty: { target: 132000, actual: 40000, net_value: 32000, achievement_pct: 30.3, slab_down: 0, gates: [], pay: 960, negative_cut: 0, total: 960 },
            collection: { target: 400000, actual: 380000, achievement_pct: 95, pay: 1140, total: 1140 },
        }, base_incentive: 2100, total: 2100, scoring: { skipped: true } };
    const finalized = sheetsOf([mansi], { finalized: true });
    assert.deepEqual(headersOf(sheetNamed(finalized, 'Collection')), ['Emp Code', 'Name', 'Showroom', 'Target (₹)', 'Collected (₹)', 'Ach %', 'Collection incentive (₹)']);
    assert.deepEqual(headersOf(sheetNamed(finalized, 'Kitty')), ['Emp Code', 'Name', 'Showroom', 'Month target (₹)', 'New Value (₹)', 'Ach %', 'Net (₹)', 'Condition',
        'Kitty pay (₹)', 'Kitty incentive (₹)']);
    /* Beside someone whose slab is known (a live what-if), the one who cannot tell reads "Not known", never blank. */
    const live = { ...mansi, emp_code: '0413', name: 'Mansi live', what_if: { as_of: '2026-10-22', running: true, gates: [], combined: [], score: null,
        heads: [{ head: 'collection', basis: 'collection', measure: 'target', value_kind: 'collection', shift: { down: 0, up: 0 },
            parts: [ladderPart({ value: 380000, reached: 2, paid: 2, pay: 1140, slabs: [[1, 0, 0.2], [2, 90, 0.3], [3, 100, 0.4]] })] }] } };
    const mixed = sheetNamed(sheetsOf([live, mansi]), 'Collection');
    assert.deepEqual(recordsOf(mixed).map((record) => record['Slab now']), ['0.3%', 'Not known']);
    assert.deepEqual(mixed.top, [[PAYOUT_POSSIBILITY_BLANK_TEXT]]);
});

test('review 22-Oct-2026: the parts add up to the head on the sheet — whole rupees when they do, the paise when whole rupees would miss by one', () => {
    /* ₹8,000.50 + ₹450.50 + ₹1,200 = ₹9,651: rounded one by one 8,001 + 451 + 1,200 = 9,652, so that person keeps the paise. */
    const row = asha();
    delete row.what_if;
    Object.assign(row.heads.diamond, { slab_pay: 8000.5, tag_bonus_pay: 450.5, special_pay: 1200, total: 9651 });
    const paise = recordOf(sheetNamed(sheetsOf([row]), 'Diamond'), 'Asha');
    assert.deepEqual([paise['Slab pay (₹)'], paise['Tag bonus (₹)'], paise['Special tags (₹)'], paise['Diamond incentive (₹)']], [8000.5, 450.5, 1200, 9651]);
    assert.equal(paise['Slab pay (₹)'] + paise['Tag bonus (₹)'] + paise['Special tags (₹)'], paise['Diamond incentive (₹)']);
    /* Parts that add up in whole rupees stay whole, paise or not (₹1,357.54 → 1,358 = the head 1,358). */
    const whole = recordOf(sheetNamed(sheetsOf([nimra()]), 'Diamond'), 'Nimra');
    assert.deepEqual([whole['Slab pay (₹)'], whole['Diamond incentive (₹)']], [1358, 1358]);
    /* Kitty pay ₹960.60 − cut ₹100.40 = ₹860.20 (the Payout sheet's 860): 961 − 100 would read 861, so the paise stay. */
    const kitty = { rso_key: 'PRA:0412', emp_code: '0412', name: 'Mansi', branch_code: 'PRA', branch_id: 7,
        heads: { kitty: { target: 132000, actual: 40000, net_value: 32020, achievement_pct: 30.3, slab_down: 0, gates: [], pay: 960.6, negative_cut: 100.4, total: 860.2 } },
        base_incentive: 860.2, total: 860.2, scoring: { skipped: true } };
    const k = recordOf(sheetNamed(sheetsOf([kitty]), 'Kitty'), 'Mansi');
    assert.deepEqual([k['Kitty pay (₹)'], k['Cut (₹)'], k['Kitty incentive (₹)']], [960.6, -100.4, 860]);
    assert.equal(Math.round(k['Kitty pay (₹)'] + k['Cut (₹)']), k['Kitty incentive (₹)']);
    assert.equal(sheetNamed(sheetsOf([kitty]), 'Payout').rows[0].at(-1), 860, 'the head column is still the Payout sheet\'s figure');
    /* Each cycle's Pays add up to the Kitty incentive too: ₹8,415.40 + ₹14,620.40 = ₹23,035.80 → 23,036; whole 8,415 + 14,620 would miss. */
    const cycles = nimra();
    Object.assign(cycles.heads.kitty.periods[0], { pay: 8415.4, total: 8415.4 });
    Object.assign(cycles.heads.kitty.periods[1], { pay: 14620.4, total: 14620.4 });
    Object.assign(cycles.heads.kitty, { pay: 23035.8, total: 23035.8 });
    const c = recordOf(sheetNamed(sheetsOf([cycles]), 'Kitty'), 'Nimra');
    assert.deepEqual([c['P1 Pays (₹)'], c['P2 Pays (₹)'], c['P3 Pays (₹)'], c['Kitty incentive (₹)']], [8415.4, 14620.4, 0, 23036]);
    /* The writer shows a figure with paise as paise, a whole one whole (#,##0.00 / #,##0). */
    assert.equal(Number.isInteger(c['P3 Pays (₹)']), true);
});

test('review 22-Oct-2026: the Kitty warnings the page shows (period data syncing, period net ≠ month net) are a Note on the Kitty sheet', () => {
    const stale = nimra();
    delete stale.what_if;
    stale.heads.kitty = { target: 123000, actual: 300000, net_value: 271000, achievement_pct: 243.9, slab_down: 0, gates: [], pay: 8130, negative_cut: 0, total: 8130,
        periods_stale: true };
    const off = nimra();
    off.heads.kitty.reconcile = { periods_net: 271000, month_net: 268500 };
    const sheet = sheetNamed(sheetsOf([stale, off, ravi()]), 'Kitty');
    assert.equal(headersOf(sheet)[headersOf(sheet).indexOf('Condition') + 1], 'Note');
    assert.deepEqual(recordsOf(sheet).map((record) => record.Note), [
        'Period data syncing: monthly figure for now',
        'Period net ₹2,71,000 ≠ month net ₹2,68,500: check before finalizing',
        undefined,
    ]);
    /* Nobody has one: no Note column. */
    assert.equal(headersOf(sheetNamed(sheetsOf([nimra()]), 'Kitty')).includes('Note'), false);
});

test('a started Kitty cycle awaiting its first sync keeps its dates and target, with only synced cycles in the exported subtotal', () => {
    const row = nimra();
    delete row.what_if;
    const head = row.heads.kitty;
    const pending = { no: 3, from: '2026-11-21', to: '2026-11-30', days: 10, target: 41000, sync_pending: true };
    head.periods = head.periods.slice(0, 2).map((period) => ({ ...period, from: period.from.replace('-10-', '-11-'), to: period.to.replace('-10-', '-11-') }));
    head.periods.push(pending);
    head.periods_pending = true;
    assert.equal(payoutWindowLabel(pending.from, pending.to), '21–30 Nov');
    assert.equal(payoutPeriodText(pending), 'target ₹41,000');
    assert.equal(payoutPeriodText(pending, true), 'target not set');
    const sheets = sheetsOf([row]);
    const kitty = recordOf(sheetNamed(sheets, 'Kitty'), row.name);
    assert.match(payoutWhatIfMissingText({ rows: [row] }), /pending Kitty cycles/);
    assert.match(payoutPossibilityMissingText({ rows: [row] }), /pending Kitty cycles/);
    assert.deepEqual(Object.fromEntries(Object.entries(kitty).filter(([key]) => key.startsWith('P3 '))),
        { 'P3 Target (₹)': 41000, 'P3 Slab': 'Sync pending' });
    assert.deepEqual([kitty['P1 Pays (₹)'], kitty['P2 Pays (₹)'], kitty['Kitty incentive (₹)']], [8415, 14620, 23035]);
    const payout = recordOf(sheetNamed(sheets, 'Payout'), row.name);
    assert.equal(payout['Kitty cycle status'], 'P3 sync pending. Totals include only synced Kitty cycles.');
    assert.equal(kitty.Note, payout['Kitty cycle status']);
    assert.equal(payout['Kitty (₹)'], 23035);
    assert.match(payoutReportCsv({ rows: [row], headDefs: HEAD_DEFS_RSO, meta: META }).csv, /P3 sync pending/);

    // On the first day of P1 the report may have no synced Kitty amount at all.
    Object.assign(head, { total: null, periods: [{ ...pending, no: 1, from: '2026-11-01', to: '2026-11-10' }] });
    const first = recordOf(sheetNamed(sheetsOf([row]), 'Payout'), row.name);
    assert.equal(first['Kitty (₹)'], undefined);
    const col = payoutReportColumns({ rows: [row], headDefs: HEAD_DEFS_RSO }).columns.find((item) => item.key === 'heads.kitty.total');
    assert.equal(col.format(null, row), '');
    assert.equal(col.format(0, row), 0);
});

test('a pre-opening Kitty cycle shows the showroom status and leaves all its figures blank', () => {
    const row = nimra();
    delete row.what_if;
    const head = row.heads.kitty;
    const period = { no: 1, from: '2026-11-01', to: '2026-11-10', target: 41000, not_trading: true, total: null };
    Object.assign(head, { not_trading: true, actual: null, net_value: null, achievement_pct: null, total: null, periods: [period] });
    assert.equal(payoutPeriodText(period), 'Showroom not trading');
    const sheets = sheetsOf([row]);
    const kitty = recordOf(sheetNamed(sheets, 'Kitty'), row.name);
    assert.deepEqual(Object.fromEntries(Object.entries(kitty).filter(([key]) => key.startsWith('P1 '))), { 'P1 Slab': 'Showroom not trading' });
    assert.equal(kitty['Kitty incentive (₹)'], undefined);
    const payout = recordOf(sheetNamed(sheets, 'Payout'), row.name);
    assert.equal(payout['Kitty (₹)'], undefined);
    assert.equal(payout['Kitty cycle status'], 'Showroom not trading');
    assert.match(payoutReportCsv({ rows: [row], headDefs: HEAD_DEFS_RSO, meta: META }).csv, /Showroom not trading/);
});

test('Kitty sheet, a carry month of 3 cycles: P1/P2/P3 groups, the Kitty incentive, the condition met on the whole head, the running cycle\'s next slab only', () => {
    const sheet = sheetNamed(sheetsOf([nimra()]), 'Kitty');
    const group = (P) => [`${P} Target (₹)`, `${P} New Value (₹)`, `${P} Ach %`, `${P} PreMature (₹)`, `${P} Old Cycle Premature (₹)`, `${P} Final Value (₹)`,
        `${P} Slab`, `${P} Pays (₹)`];
    assert.deepEqual(headersOf(sheet), ['Emp Code', 'Name', 'Showroom', 'Month target (₹)', 'New Value (₹)', 'Ach %', 'Net (₹)', 'Condition',
        ...group('P1'), ...group('P2'), ...group('P3'),
        'Kitty incentive (₹)', 'If collection reaches 75% (₹)', 'P3 next slab: add Kitty (₹)', 'P3 next slab: paid at', 'P3 next slab: you get (₹)']);
    assert.deepEqual(sheet.rows, [['0255', 'Nimra', 'MMK', 123000, 300000, 243.9, 271000, 'Collection below 75% → 1 slab down',
        41000, 125000, 304.9, 26000, 0, 99000, '8.5%', 8415,
        41000, 175000, 426.8, 3000, 0, 172000, '8.5%', 14620,
        41000, 0, 0, 0, 0, 0, '3%', 0,
        23035, 27100, 20500, '3% (1 slab down)', 615]]);
    /* The cycles add up to the head; the condition met is today's Kitty plus P1's and P2's change (₹8,415 → ₹9,900, ₹14,620 → ₹17,200):
       a month-level condition moves every cycle of the month (round 2's money-truth rule), the over ones too. */
    assert.equal(8415 + 14620 + 0, 23035);
    assert.equal(23035 + (9900 - 8415) + (17200 - 14620), 27100);
    /* The running cycle's next slab is the page's running-cycle table, first row with a "then": add ₹20,500 → P3 pays ₹615.
       P1 and P2 are over: no next slab for them (owner 13:35, "agar cycle nikl gya to usko mt cherdo"). */
    const running = payoutHeadWhatIf(nimra(), 'kitty', 'Kitty');
    assert.deepEqual([running.running.rows[1].add, running.running.rows[1].then], ['₹20,500', '₹615']);
    /* … paid at 3%, a slab down while collection is below 75%, as the page's line under the table says. */
    assert.equal(running.lines[0], 'Collection is below 75%, so P3 pays 1 slab down.');
    assert.equal(headersOf(sheet).some((header) => /^P[12] next slab/.test(header)), false);
});

test('Kitty sheet without a what-if: carried, cut on the last cycle and not started in words, the cut a minus, blanks for a cycle not started, the top row says why', () => {
    const sheet = sheetNamed(sheetsOf([nimra(), ravi()]), 'Kitty');
    assert.deepEqual(sheet.top, [[PAYOUT_POSSIBILITY_BLANK_TEXT]]);
    assert.deepEqual(sheet.rows[1], ['0300', 'Ravi', 'Unassigned', 120000, 60000, 50, -15000, null,
        40000, 12000, 30, 18000, 0, -6000, 'Carried to P2', 0,
        40000, 48000, 120, 51000, -6000, -9000, 'Cut 10%', -900,
        40000, null, null, null, null, null, 'Starts 21 Oct', null,
        -900, null, null, null, null]);
    /* Nobody in the download has a what-if (and the month is not over): no possibility column, and the one top row. */
    const alone = sheetNamed(sheetsOf([ravi()]), 'Kitty');
    assert.deepEqual(alone.top, [['Possibility columns are not worked out for this payout. Refresh to try again.']]);
    assert.equal(headersOf(alone).at(-1), 'Kitty incentive (₹)');
    /* A last cycle whose negative is not cut (Deduct % of 0, or a snapshot before the cut) is "Not carried (month ends)". */
    const uncut = ravi();
    Object.assign(uncut.heads.kitty.periods[1], { negative_cut: 0, total: 0 });
    uncut.heads.kitty.periods = uncut.heads.kitty.periods.slice(0, 2);
    assert.equal(recordOf(sheetNamed(sheetsOf([uncut]), 'Kitty'), 'Ravi')['P2 Slab'], 'Not carried (month ends)');
});

test('Kitty sheet, one cycle (K = 1) with a cut, and a Previous-slab month of cycles: the cut in its own column, Net in place of Final Value', () => {
    /* Mansi-like (the owner's October file: "target ₹1.32 L · achieved ₹40k (30.3%) · net … · pay ₹960 − cut ₹100"). */
    const mansi = () => ({
        rso_key: 'PRA:0412', emp_code: '0412', name: 'Mansi sharma', branch_code: 'PRA', branch_id: 7,
        heads: { kitty: { target: 132000, actual: 40000, net_value: 32000, achievement_pct: 30.3, slab_down: 0, gates: [], pay: 960, negative_cut: 100, total: 860 } },
        base_incentive: 860, total: 860, scoring: { skipped: true },
        what_if: { as_of: '2026-10-22', running: true, gates: [], combined: [], score: null,
            heads: [{ head: 'kitty', basis: 'kitty_month', measure: 'target', value_kind: 'kitty_net', shift: { down: 0, up: 0 },
                parts: [ladderPart({ value: 32000, reached: 1, paid: 1, pay: 960, slabs: KITTY_SLABS,
                    perSlab: (no) => (no > 1 ? { more: [0, 0, 26000, 92000, 158000][no], pays_after: [0, 0, 2900, 10540, 19000][no] } : {}) })] }] },
    });
    const sheet = sheetNamed(sheetsOf([mansi()]), 'Kitty');
    assert.deepEqual(headersOf(sheet), ['Emp Code', 'Name', 'Showroom', 'Month target (₹)', 'New Value (₹)', 'Ach %', 'Net (₹)', 'Condition',
        'Slab now', 'Kitty pay (₹)', 'Cut (₹)', 'Kitty incentive (₹)', 'At 3% (₹)', 'At 5% (₹)', 'At 8.5% (₹)', 'At 10% (₹)',
        'Next slab: add Kitty (₹)', 'Next slab: paid at', 'Next slab: you get (₹)']);
    /* The next slab is paid at its own 5% (nothing keeps it down): the column names it. */
    assert.deepEqual(sheet.rows, [['0412', 'Mansi sharma', 'PRA', 132000, 40000, 30.3, 32000, null, '3%', 960, -100, 860, 960, 1600, 2720, 3200, 26000, '5%', 2900]]);
    /* Kitty pay + Cut = Kitty incentive: the cut is never lost. */
    assert.equal(960 + -100, 860);
    /* Nobody cut: no Cut column. */
    const noCut = mansi();
    Object.assign(noCut.heads.kitty, { negative_cut: 0, total: 960 });
    assert.equal(headersOf(sheetNamed(sheetsOf([noCut]), 'Kitty')).includes('Cut (₹)'), false);
    /* Asha: Previous slab, two cycles, P2 negative and cut at P1's slab; no PreMature / Old Cycle Premature / Final Value on such a month. */
    const asha2 = sheetNamed(sheetsOf([asha()]), 'Kitty');
    assert.deepEqual(headersOf(asha2), ['Emp Code', 'Name', 'Showroom', 'Month target (₹)', 'New Value (₹)', 'Ach %', 'Net (₹)', 'Condition',
        'P1 Target (₹)', 'P1 New Value (₹)', 'P1 Ach %', 'P1 Net (₹)', 'P1 Slab', 'P1 Pays (₹)',
        'P2 Target (₹)', 'P2 New Value (₹)', 'P2 Ach %', 'P2 Net (₹)', 'P2 Slab', 'P2 Pays (₹)',
        'Kitty incentive (₹)', 'If showroom Kitty reaches 110% (₹)']);
    assert.deepEqual(asha2.rows[0].slice(3), [200000, 150000, 75, 140000, null, 100000, 100000, 100, 110000, '4%', 4400,
        100000, 50000, 50, -20000, 'Cut 2.5% (P1 slab)', -500, 3900, 5000]);
    /* One cycle and cycles in one download (a guard): both groups. */
    const mixed = headersOf(sheetNamed(sheetsOf([mansi(), nimra()]), 'Kitty'));
    for (const header of ['Kitty pay (₹)', 'Cut (₹)', 'P3 Slab', 'At 10% (₹)', 'If collection reaches 75% (₹)', 'Next slab: add Kitty (₹)', 'P3 next slab: you get (₹)']) {
        assert.ok(mixed.includes(header), header);
    }
});

test('Collection sheet: Target / Collected / Ach %, the slab now, then every slab, the next slab "collect more"', () => {
    const plain = sheetNamed(sheetsOf([asha()]), 'Collection');
    assert.deepEqual(headersOf(plain), ['Emp Code', 'Name', 'Showroom', 'Target (₹)', 'Collected (₹)', 'Ach %', 'Slab now', 'Collection incentive (₹)']);
    assert.deepEqual(plain.rows, [['0012', 'Asha', 'QA1', 400000, 380000, 95, '0.3%', 1140]]);
    const row = asha();
    row.what_if.heads.push({ head: 'collection', basis: 'collection', measure: 'target', value_kind: 'collection', shift: { down: 0, up: 0 },
        parts: [ladderPart({ value: 380000, reached: 2, paid: 2, pay: 1140, slabs: [[1, 0, 0.2], [2, 90, 0.3], [3, 100, 0.4]],
            perSlab: (no) => (no === 3 ? { more: 20000, pays_after: 1600 } : {}) })] });
    row.heads.collection.gates = ['store_total_sale < 70%'];
    row.heads.collection.slab_down = 1;
    const sheet = sheetNamed(sheetsOf([row]), 'Collection');
    assert.deepEqual(headersOf(sheet), ['Emp Code', 'Name', 'Showroom', 'Target (₹)', 'Collected (₹)', 'Ach %', 'Condition', 'Slab now', 'Collection incentive (₹)',
        'At 0.2% (₹)', 'At 0.3% (₹)', 'At 0.4% (₹)', 'Next slab: collect more (₹)', 'Next slab: paid at', 'Next slab: you get (₹)']);
    assert.deepEqual(sheet.rows, [['0012', 'Asha', 'QA1', 400000, 380000, 95, 'Store sale below 70% → 1 slab down', '0.3%', 1140, 760, 1140, 1520, 20000, '0.4%', 1600]]);
});

test('Kitty on bill sheet: one row per bill, the month\'s measure columns, paid as, RSOs on bill, your share with its paise, "+ N more bills"', () => {
    const sheet = sheetNamed(sheetsOf([nimra(), ravi()]), 'Kitty on bill');
    assert.deepEqual(headersOf(sheet), ['Emp Code', 'Name', 'Showroom', 'Bill no', 'Bill showroom', 'Date', 'Bill (₹)', 'SLS (₹)', 'Upsell %',
        'Kitty (₹)', 'Kitty share %', 'Paid as', 'RSOs on bill', 'Your share (₹)']);
    assert.deepEqual(sheet.rows, [
        ['0255', 'Nimra', 'MMK', '6851', 'MMK', '3 Oct 2026', 84930, 40000, 52.9, null, null, 'Gold Plain', 1, 100],
        ['0255', 'Nimra', 'MMK', '6902', 'MMK', '12 Oct 2026', 50000, 20000, 60, null, null, 'Gold Plain', 1, 100],
        ['0300', 'Ravi', 'Unassigned', '1', 'QA2', '2 Oct 2026', 1000, null, null, 150, 15, 'Diamond', 2, 50],
        ['0300', 'Ravi', 'Unassigned', '2', 'QA2', '2 Oct 2026', 1000, null, null, 150, 15, 'Diamond', 1, 100],
        ['0300', 'Ravi', 'Unassigned', '+ 101 more bills', null, null, null, null, null, null, null, null, null, null],
    ]);
    assert.equal(sheet.top, undefined);
    /* A share split three ways keeps its paise (₹8.33), as on the page; a month by "times": SLS and Times; on MRP: "MRP (₹)". */
    const row = nimra();
    Object.assign(row.heads.kitty_bill, { min_multiple: 2, bills: 1, counts: { antique: 1 }, pay: { antique: 8.33 }, total: 8.33 });
    delete row.heads.kitty_bill.min_upsell_pct;
    row.heads.kitty_bill.list = [{ invno: '7001', showroom: 'MMK', date: '2026-10-09', bill_value: 90000, sls_amount: 40000, multiple: 2.25,
        mix: 'antique', paid_as: 'antique', rate: 25, amount: 8.33, rsos: 3 }];
    const times = sheetNamed(sheetsOf([row]), 'Kitty on bill');
    assert.deepEqual(headersOf(times).slice(6, 9), ['Bill (₹)', 'SLS (₹)', 'Times']);
    assert.deepEqual(times.rows, [['0255', 'Nimra', 'MMK', '7001', 'MMK', '9 Oct 2026', 90000, 40000, 2.25, 'Antique', 3, 8.33]]);
    const mrp = ravi();
    mrp.heads.kitty_bill.base = 'mrp_with_tax';
    assert.equal(headersOf(sheetNamed(sheetsOf([mrp]), 'Kitty on bill'))[6], 'MRP (₹)');
    /* The rule is on but no bill qualified: the sheet is there with one top row. */
    const none = nimra();
    Object.assign(none.heads.kitty_bill, { bills: 0, list: [], counts: {}, pay: {}, total: 0 });
    assert.deepEqual(sheetNamed(sheetsOf([none]), 'Kitty on bill').top, [['No bill qualified this month.']]);
    assert.deepEqual(sheetNamed(sheetsOf([none]), 'Kitty on bill').rows, []);
});

test('Scoring sheet: score, payout %, base and final, each parameter in its own unit with a manual score marked, then the incentive at each tier above today', () => {
    const sheet = sheetNamed(sheetsOf([asha()]), 'Scoring');
    assert.deepEqual(headersOf(sheet), ['Emp Code', 'Name', 'Showroom', 'Score %', 'Payout %', 'Base incentive (₹)', 'Final incentive (₹)',
        'Mystery audit actual %', 'Mystery audit target %', 'Mystery audit ach %', 'Mystery audit weight', 'Mystery audit score', 'Mystery audit set by admin',
        'Walk-ins actual', 'Walk-ins target', 'Walk-ins ach %', 'Walk-ins weight', 'Walk-ins score',
        'If score reaches 90.1% (payout 100%) (₹)', 'If score reaches 101% (payout 120%) (₹)']);
    assert.deepEqual(sheet.rows, [['0012', 'Asha', 'QA1', 76.5, 90, 15290, 13761, 80, 90, 88.9, 20, 17.8, 'Yes', 120, 150, 80, 10, 8, 15290, 18348]]);
    /* The tiers are "What you could get"'s figures. */
    const box = payoutCouldGet(asha()).lines.filter((line) => line.label.startsWith('If score'));
    assert.deepEqual(box.map((line) => line.total), [15290, 18348]);
    /* Two people: the tiers above each one's today, in tier order, blank where a tier is not above that person's. */
    const two = sheetNamed(sheetsOf([nimraScored(), asha()]), 'Scoring');
    assert.deepEqual(headersOf(two).filter((header) => header.startsWith('If score')), ['If score reaches 90.1% (payout 100%) (₹)', 'If score reaches 101% (payout 110%) (₹)',
        'If score reaches 101% (payout 120%) (₹)', 'If score reaches 125% (payout 120%) (₹)']);
    assert.deepEqual(two.rows.map((cells) => cells.slice(-4)), [[null, 39678, null, 43285], [15290, null, 18348, null]]);
    /* A rupee parameter: actual and target in ₹ (target = base × target %, as the panel shows it). */
    const rupee = asha();
    rupee.scoring.params.push({ param_key: 'avg_bill', label: 'Avg bill', section: 1, source: 'auto', actual: 45210.4, target_pct: 110, base: 40000, ach_pct: 102.8, weightage: 10, score: 10 });
    const rupeeRecord = recordOf(sheetNamed(sheetsOf([rupee]), 'Scoring'), 'Asha');
    assert.deepEqual([rupeeRecord['Avg bill actual (₹)'], rupeeRecord['Avg bill target (₹)'], rupeeRecord['Avg bill ach %']], [45210, 44000, 102.8]);
    /* No manual score anywhere: no "set by admin" column. */
    const auto = asha();
    auto.scoring.params[0].manual_score = false;
    assert.equal(headersOf(sheetNamed(sheetsOf([auto]), 'Scoring')).some((header) => header.endsWith('set by admin')), false);
    /* "Scorecard could not be read": the sheet holds the one top row saying so, and no figures. */
    const unread = sheetNamed(sheetsOf([{ ...asha(), scoring: { unavailable: true }, scoring_unavailable: true, total: null, what_if: undefined }]), 'Scoring');
    assert.deepEqual(unread.top, [['Scorecard could not be read, so the payout is on hold. Refresh to try again.']]);
    assert.deepEqual(unread.rows, []);
});

test('staff tabs: Sale on flat slabs named by threshold, Diamond / Antique by the store\'s share with the 80% condition, Kitty on the store\'s net', () => {
    const sheets = staffSheetsOf([manager()]);
    const sale = sheetNamed(sheets, 'Sale');
    assert.deepEqual(headersOf(sale), ['Emp Code', 'Name', 'Showroom', 'Store target (₹)', 'Store sale (₹)', 'Ach %', 'Slab now', 'Sale incentive (₹)',
        'At ≥ 0% (₹)', 'At ≥ 90% (₹)', 'Next slab: store sells more (₹)', 'Next slab: paid at', 'Next slab: you get (₹)']);
    assert.deepEqual(sale.rows, [['SM1', 'Manager MMK', 'MMK', 130000000, 94044430, 72.1, '₹5,000', 5000, 5000, 10000, 22955570, '₹10,000', 10000]]);
    const diamond = sheetNamed(sheets, 'Diamond');
    assert.deepEqual(headersOf(diamond), ['Emp Code', 'Name', 'Showroom', 'Store total sale (₹)', 'Store Diamond sale (₹)', 'Diamond share %', 'Condition', 'Slab now',
        'Diamond incentive (₹)', 'At 0.1% (₹)', 'At 0.2% (₹)', 'If store sale reaches 80% (₹)', 'Next slab: store sells more Diamond (₹)', 'Next slab: you get (₹)']);
    assert.deepEqual(diamond.rows, [['SM1', 'Manager MMK', 'MMK', 94044430, 7287216, 7.7, 'Store sale below 80% → 1 slab down', '0.1%', 7287, 7287, 14574, 14574, null, null]]);
    /* A head the server sent no ladder for: the figures, no possibility columns. */
    assert.deepEqual(headersOf(sheetNamed(sheets, 'Antique - PJWS')), ['Emp Code', 'Name', 'Showroom', 'Store total sale (₹)', 'Store Antique / PJWS sale (₹)',
        'Antique / PJWS share %', 'Condition', 'Slab now', 'Antique / PJWS incentive (₹)']);
    assert.deepEqual(sheetNamed(sheets, 'Antique - PJWS').rows[0].slice(3), [94044430, 27808941, 29.6, null, '0.05%', 13904]);
    assert.deepEqual(headersOf(sheetNamed(sheets, 'Kitty')), ['Emp Code', 'Name', 'Showroom', 'Store target (₹)', 'New Value (₹)', 'Ach %', 'Net (₹)', 'Slab now', 'Kitty incentive (₹)']);
    assert.deepEqual(sheetNamed(sheets, 'Kitty').rows[0].slice(3), [3500000, 2975000, 85, 271000, '1%', 2710]);
    /* The staff Kitty on the store's net with a ladder: "store adds Kitty". */
    const row = manager();
    row.what_if.heads.push({ head: 'kitty', basis: 'store_target', measure: 'target', value_kind: 'store_kitty_net', shift: { down: 0, up: 0 },
        parts: [ladderPart({ value: 271000, reached: 1, paid: 1, pay: 2710, slabs: [[1, 0, 1], [2, 100, 2]], perSlab: (no) => (no === 2 ? { more: 525000, pays_after: 6920 } : {}) })] });
    assert.deepEqual(headersOf(sheetNamed(staffSheetsOf([row]), 'Kitty')).slice(-4), ['At 1% (₹)', 'At 2% (₹)', 'Next slab: store adds Kitty (₹)', 'Next slab: you get (₹)']);
    /* No what-if (a month over): a flat slab now is still read from the head (its pay is its rate). */
    const past = { ...manager(), what_if: undefined };
    const pastSale = sheetNamed(staffSheetsOf([past], { monthOver: true }), 'Sale');
    assert.deepEqual(pastSale.rows, [['SM1', 'Manager MMK', 'MMK', 130000000, 94044430, 72.1, '₹5,000', 5000]]);
    assert.deepEqual(pastSale.top, [['This month is over, so there are no possibility columns.']]);
});

test('the Condition words: below / reached with the slabs moved, two on one side named together, pooled showrooms, the staff note, a note it cannot read', () => {
    assert.equal(payoutConditionText({ gates: ['store_total_sale < 80%'], slab_down: 1 }, 'diamond'), 'Store sale below 80% → 1 slab down');
    assert.equal(payoutConditionText({ gates: ['collection ≥ 100% ↑1'], slab_up: 1 }, 'kitty'), 'Collection reached 100% → 1 slab up');
    assert.equal(payoutConditionText({ gates: ['collection ≥ 100% ↑2'] }, 'kitty'), 'Collection reached 100% → 2 slabs up');
    assert.equal(payoutConditionText({ gates: ['store_total_sale < 80%', 'kitty_vs_store_kitty < 75%'], slab_down: 1 }, 'diamond'),
        'Store sale below 80% · Showroom Kitty below 75% → 1 slab down');
    assert.equal(payoutConditionText({ gates: ['store_total_sale < 80%', 'collection ≥ 110% ↑1'], slab_down: 2, slab_up: 1 }, 'antique'),
        'Store sale below 80% → 2 slabs down · Collection reached 110% → 1 slab up');
    assert.equal(payoutConditionText({ gates: ['store_category_sale < 60%'], slab_down: 1 }, 'antique'), 'Store Antique sale below 60% → 1 slab down');
    assert.equal(payoutConditionText({ gates: ['kitty_vs_store_kitty < 80%'], slab_down: 1 }, 'kitty', [{ code: 'QA1' }, { code: 'QA2' }]),
        'Showroom Kitty (QA1 + QA2) below 80% → 1 slab down');
    assert.equal(payoutConditionText({ gates: ['store sale < 80%'], slab_down: 1 }, 'diamond'), 'Store sale below 80% → 1 slab down');
    assert.equal(payoutConditionText({ gates: ['store_gold_sale < 60%'], slab_down: 1 }, 'diamond'), 'Store gold sale below 60% → 1 slab down');
    assert.equal(payoutConditionText({ gates: ['something new'] }, 'diamond'), 'something new');
    assert.equal(payoutConditionText({ gates: [] }, 'diamond'), '');
    assert.equal(payoutConditionText(undefined, 'diamond'), '');
});

test('nothing assumes a count: a 6-slab ladder, a Kitty month of 2 cycles and a head this page does not know render with no code change', () => {
    const row = nimra();
    const six = [[1, 0, 0.1], [2, 3, 0.15], [3, 5, 0.2], [4, 7, 0.25], [5, 9, 0.3], [6, 11, 0.4]];
    row.what_if.heads[0].parts = [ladderPart({ value: 543017, reached: 4, paid: 3, pay: 1086.03, slabs: six,
        perSlab: (no) => (no > 4 ? { more: [0, 0, 0, 0, 0, 900000, 2000000][no], pays_after: [0, 0, 0, 0, 0, 4329.05, 10172.07][no] } : {}) })];
    row.what_if.gates[0].changes[0] = { head: 'diamond', period_no: null, from: 1086.03, to: 1357.54, slab_from: 3, slab_to: 4, rate_from: 0.2, rate_to: 0.25 };
    Object.assign(row.heads.diamond, { slab_no: 3, slab_rate: 0.2, slab_pay: 1086.03, total: 1086.03 });
    const diamond = payoutHeadWhatIf(row, 'diamond', 'Diamond');
    assert.deepEqual(tableOf(diamond), [
        ['0.1%', '₹543', ''], ['0.15%', '₹815', ''], ['0.2%', '₹1,086', '← you get this now'], ['0.25%', '₹1,358', '← if store sale reaches 80%'],
        ['0.3%', '₹1,629', ''], ['0.4%', '₹2,172', '(top slab)'],
    ]);
    assert.equal(diamond.nextLine, 'Next slab: sell ₹9,00,000 more Diamond → Diamond pays ₹4,329');
    /* K = 2: P1 over, P2 running. */
    row.what_if.heads[2].parts = [
        ladderPart({ period: { no: 1, from: '2026-10-01', to: '2026-10-15', running: false, not_started: false }, value: 60000, reached: 3, paid: 2, pay: 3000,
            slabs: KITTY_SLABS.slice(0, 3) }),
        ladderPart({ period: { no: 2, from: '2026-10-16', to: '2026-10-31', running: true, not_started: false }, value: 15000, reached: 1, paid: 1, pay: 450,
            slabs: KITTY_SLABS.slice(0, 3), perSlab: (no) => (no > 1 ? { more: [0, 0, 5000, 25000][no], pays_after: [0, 0, 600, 3400][no] } : {}) }),
    ];
    row.what_if.gates[1].changes = [{ head: 'kitty', period_no: 1, from: 3000, to: 5100, slab_from: 2, slab_to: 3, rate_from: 5, rate_to: 8.5 }];
    const kitty = payoutHeadWhatIf(row, 'kitty', 'Kitty');
    assert.equal(kitty.running.title, 'P2 · 16–31 Oct · running · Final Value so far ₹15,000');
    /* ₹600 is 3% of ₹20,000 (a slab down), ₹3,400 is 8.5% of ₹40,000 (its own slab): not every row moved, so the
       moved row names its rate and no "pays 1 slab down" line is written. */
    assert.deepEqual(kitty.running.rows.map((item) => [item.rate, item.amount, item.marker, item.add, item.then]), [
        ['3%', '₹450', '← you get this now', '', ''], ['5%', '₹750', '', '₹5,000', '₹600 at 3%'], ['8.5%', '₹1,275', '(top slab)', '₹25,000', '₹3,400'],
    ]);
    assert.deepEqual(kitty.lines, ['P1 is over, so more Kitty does not change it.', 'If collection reaches 75%, P1 also goes up.']);
    assert.equal(payoutCouldGet(row).lines[1].sub, 'You need ₹75,000 more collection. P1 also goes up: collection is checked on the whole month.');
    /* The sheets follow: six "At" columns on Diamond; P1 and P2 groups on Kitty (the head's own cycles), P2's next slab. */
    row.heads.kitty.periods = [
        { no: 1, from: '2026-10-01', to: '2026-10-15', target: 61500, actual: 150000, net_value: 60000, achievement_pct: 243.9, slab_rate: 5, pay: 3000, negative_cut: 0, carry_in: 0, premature: 90000, final_value: 60000, total: 3000 },
        { no: 2, from: '2026-10-16', to: '2026-10-31', target: 61500, actual: 15000, net_value: 15000, achievement_pct: 24.4, slab_rate: 3, pay: 450, negative_cut: 0, carry_in: 0, premature: 0, final_value: 15000, total: 450 },
    ];
    Object.assign(row.heads.kitty, { periods_count: 2, pay: 3450, total: 3450 });
    const sheets = sheetsOf([row]);
    assert.equal(headersOf(sheetNamed(sheets, 'Diamond')).filter((header) => header.startsWith('At ')).length, 6);
    assert.deepEqual(sheetNamed(sheets, 'Diamond').rows[0].slice(-4), [1358, 900000, '0.3%', 4329]);
    const kittyHeaders = headersOf(sheetNamed(sheets, 'Kitty'));
    assert.deepEqual(kittyHeaders.filter((header) => header.endsWith(' Slab')), ['P1 Slab', 'P2 Slab']);
    assert.deepEqual(kittyHeaders.slice(-5), ['Kitty incentive (₹)', 'If collection reaches 75% (₹)', 'P2 next slab: add Kitty (₹)', 'P2 next slab: paid at',
        'P2 next slab: you get (₹)']);
    /* ₹600 is 3% of ₹20,000: the page's "₹600 at 3%", a slab down. */
    assert.deepEqual(sheetNamed(sheets, 'Kitty').rows[0].slice(-5), [3450, 5550, 5000, '3% (1 slab down)', 600]);
    /* A head key or a value this page does not know reads in words, on its own sheet. */
    row.what_if.heads.push({ head: 'gold_coin', basis: 'own_target', measure: 'target', value_kind: 'new_kind', shift: { down: 0, up: 0 },
        parts: [ladderPart({ value: 1000, reached: 1, paid: 1, pay: 10, slabs: [[1, 0, 1]] })] });
    row.heads.gold_coin = { target: 1000, actual: 1000, achievement_pct: 100, slab_rate: 1, total: 10, gates: [] };
    const coin = payoutHeadWhatIf(row, 'gold_coin');
    assert.deepEqual([coin.valueLine, coin.nowLine, coin.amountHeader, coin.nextLine], ['gold coin value: ₹1,000', 'You get 1% now', 'On today\'s value', 'You are on the top slab.']);
    const withCoin = sheetsOf([row], { headDefs: [...HEAD_DEFS_RSO, { key: 'gold_coin', label: 'Gold coin' }] });
    assert.deepEqual(withCoin.map((sheet) => sheet.name).slice(-3), ['Gold coin', 'Kitty on bill', 'What you could get']);
    assert.deepEqual(headersOf(sheetNamed(withCoin, 'Gold coin')), ['Emp Code', 'Name', 'Showroom', 'Target (₹)', 'Achieved (₹)', 'Ach %', 'Slab now', 'Gold coin incentive (₹)',
        'At 1% (₹)', 'Next slab: add more (₹)', 'Next slab: you get (₹)']);
    assert.deepEqual(payoutGateInfo('store_gold_sale < 60%'), { dir: 'down', text: 'store gold sale was below 60% → slab down' });
});

test('the window label and the gate words the page moved here read as before', () => {
    assert.equal(payoutWindowLabel('2026-10-01', '2026-10-10'), '1–10 Oct');
    assert.deepEqual(payoutGateInfo('store_total_sale < 80%'), { dir: 'down', text: 'Store sale was below 80% → slab down' });
    assert.deepEqual(payoutGateInfo('collection ≥ 100% ↑1'), { dir: 'up', text: 'Collection crossed 100% → slab up' });
    assert.deepEqual(payoutGateInfo('kitty_vs_store_kitty < 80%', [{ code: 'QA1' }, { code: 'QA2' }]), { dir: 'down', text: 'Showroom kitty (QA1 + QA2) was below 80% → slab down' });
    assert.deepEqual(payoutGateInfo('store sale < 80%'), { dir: 'down', text: 'store sale < 80%' });
});

/* ---------- the page ---------- */

test('the page: Download Excel beside Download CSV with the same rule, the writer loaded on use, one report block for both, the words from payoutWorkbook.js', () => {
    const source = fs.readFileSync(new URL('../src/pages/targets/RsoIncentivePayout.jsx', import.meta.url), 'utf8');
    assert.match(source, /\{data\?\.rows\?\.length > 0 && <Button label="Download CSV" variant="ghost" size="sm" onClick=\{download\} \/>\}\s*\{data\?\.rows\?\.length > 0 && <Button label="Download Excel" variant="ghost" size="sm" onClick=\{downloadExcel\} disabled=\{buildingExcel\} \/>\}/);
    assert.match(source, /await import\('\.\.\/\.\.\/utils\/xlsxWriter\.js'\)/);
    assert.match(source, /downloadXlsx\(name, await buildXlsx\(\{ sheets \}\)\)/);
    assert.match(source, /const name = `incentive-\$\{tab\}-\$\{month\}\.xlsx`;/);
    assert.match(source, /payoutWorkbookSheets\(\{ rows: rowsAll, headDefs, csvHeadDefs, meta: reportMeta\(rowsAll\)/);
    assert.match(source, /downloadCsv\(`incentive-\$\{tab\}-\$\{month\}\.csv`, csv\);/);
    /* No role decides who sees the what-if (owner 22-Oct-2026, 11:05: "Everyone, RSO too"). */
    assert.doesNotMatch(source, /what_if_hidden|whatIfHidden/);
    /* The moved helpers are not copied back into the page. */
    assert.doesNotMatch(source, /const (fmtWin|gateInfo|GATE_LABEL|SHOWROOM_GATES|scoringMetricDetail|scorePct|scoreNumber|PERCENT_ACTUAL_PARAMS) =/);
});

test('round 2 on the page: each head\'s what-if under its own lines, one "What you could get" box before scoring, round 1\'s ladder and if-met lines gone', () => {
    const source = fs.readFileSync(new URL('../src/pages/targets/RsoIncentivePayout.jsx', import.meta.url), 'utf8');
    /* The words come from payoutWorkbook.js, the same code as the Excel's sheets. */
    assert.match(source, /whatIfView=\{payoutHeadWhatIf\(row, hd\.key, hd\.label\)\}/);
    assert.match(source, /<HeadWhatIf label=\{label\} view=\{whatIfView\} \/>\s*<\/div>\);/);
    const body = source.slice(source.indexOf('className="tva-perf-grid"'));
    const grid = body.indexOf('<HeadLine'), box = body.indexOf('<CouldGet row={row} />'), scoring = body.indexOf('<ScoringBreakdown row={row} />');
    assert.ok(grid >= 0 && box > grid && scoring > box, 'heads, then the box, then scoring');
    assert.match(source, /const box = payoutCouldGet\(row\);\s*if \(!box\) return null;/);
    assert.match(source, /<th scope="col" className="tva-couldget__title">What you could get<\/th>\s*<th scope="col" className="is-num">Incentive<\/th>/);
    assert.match(source, /<td className="tva-couldget__gain" style=\{line\.gain > 0 \? \{ color: 'var\(--success\)' \} : undefined\}>\{line\.gainText\}<\/td>/);
    assert.match(source, /<div className="tva-mini__note">\{PAYOUT_WHAT_IF_NOTE\}<\/div>/);
    /* The marker has a cell of its own after the amount; the running cycle names its then-pays for the phone line. */
    assert.match(source, /<td className="is-num tva-whatif__amount">\{item\.amount\}<\/td>\s*<td className="tva-whatif__mark">\{item\.marker\}<\/td>/);
    assert.match(source, /data-then=\{cycle\.thenWords\}/);
    /* Round 1 is gone: the "Slab ladder" disclosure, its big table, the if-met line under a gate note and the "If conditions met" card. */
    assert.doesNotMatch(source, /Slab ladder|If reached|SlabLadder|LadderTable|IfConditionsMet|payoutGateIfMetLine|tva-ladder|tva-ifmet|tva-mini__ifmet/);
});

test('the what-if styles: the slab table keeps its columns, amounts never wrap, the running Kitty table stacks one line per slab on a phone; round 1 rules gone', () => {
    const css = fs.readFileSync(new URL('../src/anvatrix/targets-bridge.css', import.meta.url), 'utf8');
    assert.doesNotMatch(css, /tva-ladder|tva-ifmet|tva-mini__ifmet/);
    assert.match(css, /\.tgx \.tva-whatif__table \.is-num \{ text-align: right; white-space: nowrap; \}/);
    assert.match(css, /\.tgx \.tva-whatif__mark \{ overflow-wrap: anywhere; \}/);
    assert.match(css, /\.tgx \.tva-couldget__table \.is-num \{ width: 1%; text-align: right; white-space: nowrap; color: var\(--ink\); \}/);
    const phoneBlocks = [];
    for (let at = css.indexOf('@media (max-width: 599px) {', css.indexOf('.tgx .tva-whatif__table')); at >= 0 && at < css.indexOf('.tgx .tva-couldget__table');
        at = css.indexOf('@media (max-width: 599px) {', at + 1)) phoneBlocks.push(css.slice(at, css.indexOf('\n}', at)));
    assert.equal(phoneBlocks.length, 2, 'the stacked cycle table, then the month-level table');
    const [phone, monthPhone] = phoneBlocks;
    /* Only the running cycle's table stacks; the month-level two-column table stays a table. */
    for (const rule of phone.match(/^ {4}\.tgx[^{]+/gm)) assert.match(rule, /tva-whatif__table--cycle/);
    assert.match(phone, /\.tgx \.tva-whatif__table--cycle td:empty \{ display: none; \}/);
    assert.match(phone, /\.tgx \.tva-whatif__table--cycle \.tva-whatif__add::before \{ content: '· add '; \}/);
    assert.match(phone, /\.tgx \.tva-whatif__table--cycle \.tva-whatif__then::before \{ content: '→ ' attr\(data-then\) ' '; \}/);
    /* Review 22-Oct-2026 (rows the same height on a phone): the month-level table, never the stacked one, fills the card,
       its rate and amount columns shrink to their figures with a half gap, and only the amount's column NAME may wrap,
       so "← if store sale reaches 80%" keeps one line at 360px (246px of card content). Never display or flex: it stays a table. */
    for (const rule of monthPhone.match(/^ {4}\.tgx[^{]+/gm)) assert.match(rule, /\.tva-whatif__table:not\(\.tva-whatif__table--cycle\)/);
    assert.match(monthPhone, /\.tgx \.tva-whatif__table:not\(\.tva-whatif__table--cycle\) \{ width: 100%; \}/);
    assert.match(monthPhone, /:is\(th, td\):not\(:last-child\) \{ padding-inline-end: var\(--space-2\); \}/);
    assert.match(monthPhone, /:is\(\.tva-whatif__rate, \.is-num\) \{ width: 1%; \}/);
    assert.match(monthPhone, /thead th\.is-num \{ white-space: normal; \}/);
    assert.doesNotMatch(monthPhone, /display:|flex|white-space: normal; \}[\s\S]*tbody/);
    /* The figures themselves still never wrap. */
    assert.match(css, /\.tgx \.tva-whatif__rate \{ white-space: nowrap; \}/);
});

/* ---------- the file itself opens ---------- */

const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url));
const XLSX = (() => { try { return backendRequire('xlsx'); } catch { return null; } })();

test('the sheets build into an .xlsx that SheetJS reads back: the names in order, figures as numbers, codes and slab rates as text, the panes frozen', { skip: XLSX ? false : 'SheetJS (xlsx) is not installed in backend/node_modules' }, async () => {
    const sheets = payoutWorkbookSheets({ rows: [nimraScored(), asha(), ravi()], headDefs: HEAD_DEFS_RSO, meta: META, tabLabel: 'RSO', unit: 'RSO' });
    const bytes = await buildXlsx({ sheets });
    const book = XLSX.read(bytes, { type: 'array' });
    assert.deepEqual(book.SheetNames, ['Report info', 'Payout', 'Diamond', 'Antique - PJWS', 'Kitty', 'Collection', 'Kitty on bill', 'Scoring', 'What you could get']);
    assert.deepEqual(book.SheetNames, sheets.map((sheet) => sheet.name), 'the writer kept every name as built (the Sheets line names them)');
    const grid = (name) => XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, defval: null, raw: true });
    const payout = grid('Payout');
    assert.equal(payout[1][0], '0255');
    assert.equal(payout[2][0], '0012');
    assert.equal(typeof payout[1][3], 'number');
    /* Diamond: no top row (everyone on it has a what-if), the header, then one row per person. */
    const diamond = grid('Diamond');
    assert.equal(diamond[0][0], 'Emp Code');
    const nimraRow = diamond.find((row) => row[1] === 'Nimra');
    const at = (header) => diamond[0].indexOf(header);
    assert.deepEqual([nimraRow[at('Own sale (₹)')], nimraRow[at('Showroom share %')], nimraRow[at('Slab now')], nimraRow[at('At 0.3% (₹)')], nimraRow[at('Next slab: you get (₹)')]],
        [543017, 7.74, '0.25%', 1629, 8686]);
    /* Kitty: Ravi has no what-if, so one top row, then the header. */
    const kitty = grid('Kitty');
    assert.equal(kitty[0][0], PAYOUT_POSSIBILITY_BLANK_TEXT);
    assert.equal(kitty[1][0], 'Emp Code');
    assert.equal(kitty.find((row) => row[1] === 'Ravi')[kitty[1].indexOf('P3 Slab')], 'Starts 21 Oct');
    const bills = grid('Kitty on bill');
    assert.deepEqual(bills.at(-1).slice(0, 4), ['0300', 'Ravi', 'Unassigned', '+ 101 more bills']);
    const could = grid('What you could get');
    assert.equal(could[0][0], PAYOUT_WHAT_IF_NOTE);
    assert.equal(could[1][0], 'As of 22 Oct 2026');
    assert.deepEqual(could[2].slice(0, 5), ['Emp Code', 'Name', 'Showroom', 'Now (₹)', 'If store sale reaches 80% (₹)']);
    assert.deepEqual(could[3].slice(0, 6), ['0255', 'Nimra', 'MMK', 36071, 39212, 40136]);
    assert.deepEqual(could.at(-1).slice(0, 4), ['0300', 'Ravi', 'Unassigned', 'Not worked out for this person.']);
    /* The panes: a head sheet freezes the header and Emp Code / Name / Showroom (below its top row when it has one). */
    const stored = Buffer.from(await buildXlsx({ sheets, compress: false })).toString('utf8');
    assert.match(stored, /<pane xSplit="3" ySplit="1" topLeftCell="D2" activePane="bottomRight" state="frozen"\/>/);
    assert.match(stored, /<pane xSplit="3" ySplit="2" topLeftCell="D3" activePane="bottomRight" state="frozen"\/>/);
});

test('a Fixed % Kitty window not started yet names only its target and its first day', () => {
    assert.equal(payoutPeriodText({ no: 2, from: '2026-11-11', to: '2026-11-20', target: 40000, actual: 0, net_value: 0, achievement_pct: 0, slab_rate: null, pay: 0, negative_cut: 0, not_started: true, total: 0 }),
        'target ₹40k · starts 11 Nov');
});
