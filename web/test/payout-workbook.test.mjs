import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { toReportCsv } from '../src/utils/csv.js';
import { payoutReportColumns, payoutReportCsv } from '../src/pages/targets/targetEditorModel.js';
import {
    PAYOUT_WHAT_IF_NOTE, PAYOUT_WORKBOOK_SHEET_NAMES, payoutCombinedText, payoutDetailLines, payoutGateIfMetLine, payoutGateInfo,
    payoutGateScenarioText, payoutLadderRowText, payoutLadderView, payoutPartTitle, payoutReportInfoRows, payoutScoreTierText,
    payoutWhatIfMissingText, payoutWindowLabel, payoutWorkbookSheets,
} from '../src/pages/targets/payoutWorkbook.js';
import { buildXlsx } from '../src/utils/xlsxWriter.js';

/* Incentive (₹) "Download Excel" and the what-if words (owner 22-Oct-2026).
   The CSV must stay byte for byte what it was ("abhi jese download ho rha h
   wo to chahiye he chahiye"), the Excel carries the CSV's sheet, every line
   of the opened row, every slab of every head and every "if the condition
   were met", and nothing assumes a count of slabs, cycles, conditions or
   tiers ("kal ko change ho to khud adjust kare"). The what-if figures are
   the server's (row.what_if); these fixtures are hand-made in its shape. */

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
        { metric: 'store_total_sale', category: null, dir: 'down', threshold_pct: 80, now_pct: 72.1, showrooms: ['MMK'], more: 4500000,
            changes: [
                { head: 'diamond', period_no: null, from: 1357.54, to: 1629.05, slab_from: 2, slab_to: 3, rate_from: 0.25, rate_to: 0.3 },
                { head: 'antique', period_no: null, from: 11478.52, to: 14348.15, slab_from: 2, slab_to: 3, rate_from: 0.2, rate_to: 0.25 },
            ],
            base_from: NIMRA_TOTAL, base_to: 39212.2, total_from: NIMRA_TOTAL, total_to: 39212.2, gain: 3141.14 },
        { metric: 'collection', category: null, dir: 'down', threshold_pct: 75, now_pct: 60.5, showrooms: null, more: 30000,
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

/* ---------- the five sheets ---------- */

test('the workbook has the five sheets in order; Report info is the CSV report block as Field / Value', () => {
    const rows = [nimra(), asha()];
    const sheets = payoutWorkbookSheets({ rows, headDefs: HEAD_DEFS_RSO, meta: META, tabLabel: 'RSO', unit: 'RSO', isRso: true });
    assert.deepEqual(sheets.map((sheet) => sheet.name), PAYOUT_WORKBOOK_SHEET_NAMES);
    assert.deepEqual(PAYOUT_WORKBOOK_SHEET_NAMES, ['Report info', 'Payout', 'Details', 'Slab ladder', 'If conditions met']);
    const csvMeta = payoutReportCsv({ rows, headDefs: HEAD_DEFS_RSO, meta: META }).csv.split('\n\n')[0].split('\n').map((line) => parseCsvLine(line));
    const info = sheets[0].rows;
    /* Every CSV block line, in its order, without the '# '; then the sheet list. */
    assert.deepEqual(info.slice(0, csvMeta.length), csvMeta.map(([key, value]) => [key.replace(/^# /, ''), value]));
    assert.deepEqual(info.at(-1), ['Sheets', 'Payout · Details · Slab ladder · If conditions met']);
    assert.deepEqual(payoutReportInfoRows({}, 0).map(([key]) => key), ['Report', 'Filters', 'Timezone', 'Generated at', 'Coverage', 'Rows', 'Sheets']);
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
    }
    const noBill = payoutWorkbookSheets({ rows: [asha()], headDefs: HEAD_DEFS_RSO, csvHeadDefs: HEAD_DEFS_RSO.filter((head) => head.key !== 'kitty_bill'), meta: META });
    assert.equal(noBill[1].columns.some((column) => column.header === 'Kitty on bill (₹)'), false);
    assert.equal(noBill[2].columns.length, 12);
    /* An RSO with no showroom on record reads Unassigned, as in the CSV. */
    const unassigned = payoutWorkbookSheets({ rows: [ravi()], headDefs: HEAD_DEFS_RSO, meta: META });
    assert.equal(unassigned[1].rows[0][2], 'Unassigned');
    assert.equal(unassigned[2].rows[0][2], 'Unassigned');
});

/* ---------- Details ---------- */

const detailsOf = (row, headDefs = HEAD_DEFS_RSO) => payoutDetailLines(row, { headDefs });
const lineOf = (lines, head, line) => lines.find((item) => item.head === head && item.line === line);

test('Details: a showroom-share head with its condition and the "If … had reached" line the panel shows; Kitty carry cycles; bills; no scoring', () => {
    const lines = detailsOf(nimra());
    const diamond = lineOf(lines, 'Diamond', 'Pay · −1 slab');
    assert.equal(diamond.detail, 'showroom share 7.74% (Diamond ₹72,87,216 of total sale ₹9,40,44,430) · own sale ₹5,43,017 · slab ₹1,358 @0.25%');
    assert.deepEqual([diamond.target, diamond.achieved, diamond.ach, diamond.rate, diamond.amount], [null, 543017, 7.74, 0.25, 1357.54]);
    const diamondLines = lines.filter((line) => line.head === 'Diamond').map((line) => [line.line, line.detail]);
    assert.deepEqual(diamondLines.slice(1), [
        ['Condition', '▼ Store sale was below 80% → slab down'],
        ['If met', 'If store sale had reached 80%: ₹1,358 → ₹1,629 on today\'s figures · MMK needs ₹45,00,000 more'],
    ]);
    assert.equal(lineOf(lines, 'Antique / PJWS', 'If met').detail, 'If store sale had reached 80%: ₹11,479 → ₹14,348 on today\'s figures · MMK needs ₹45,00,000 more');
    /* Kitty paid by cycle: the condition's cycle changes added to the head's whole amount. */
    assert.equal(lineOf(lines, 'Kitty', 'If met').detail, 'If your collection had reached 75%: ₹23,035 → ₹27,100 on today\'s figures · ₹30,000 more collection needed');
    assert.equal(lineOf(lines, 'Kitty', 'P1 · 1–10 Oct').detail,
        'target ₹41,000 · New Value ₹1,25,000 (304.9%) · Old Cycle Premature ₹0 · PreMature ₹26,000 · Final Value ₹99,000 → slab 8.5%');
    assert.equal(lineOf(lines, 'Kitty', 'P1 · 1–10 Oct').amount, 8415);
    assert.deepEqual(lines.filter((line) => line.head === 'Kitty on bill').map((line) => [line.line, line.amount]),
        [['Pay', 200], ['Bill 6851 · MMK · 3 Oct', 100], ['Bill 6902 · MMK · 12 Oct', 100]]);
    assert.equal(lineOf(lines, 'Kitty on bill', 'Pay').detail, '2 bills with an upsell of 50% or more · Gold Plain 2 bills ₹200');
    assert.equal(lineOf(lines, 'Kitty on bill', 'Bill 6851 · MMK · 3 Oct').detail, 'bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain');
    assert.deepEqual([lines.at(-2).head, lines.at(-2).line, lines.at(-2).detail], ['Scoring', 'Scoring unavailable', 'No active scoring parameters were returned for this payout.']);
    assert.deepEqual([lines.at(-1).line, lines.at(-1).detail, lines.at(-1).amount], ['Total', 'Actual ₹36,071 · Final ₹36,071', NIMRA_TOTAL]);
    /* No what-if: the gate note alone, as before. */
    const plain = detailsOf({ ...nimra(), what_if: undefined });
    assert.equal(plain.some((line) => line.line === 'If met'), false);
    assert.equal(plain.filter((line) => line.line === 'Condition').length, 3);
});

test('Details: own target with tag bonus and special, special (other), Kitty on Previous slab with its cut, collection, scoring with a manual score', () => {
    const lines = detailsOf(asha());
    const diamond = lineOf(lines, 'Diamond', 'Pay');
    assert.match(diamond.detail, /^target ₹15 L · achieved ₹16\.5 L \(110%\) · slab ₹8,000 @0\.5% · tag bonus \+₹450 · special ₹1,200$/);
    assert.deepEqual([diamond.target, diamond.achieved, diamond.ach, diamond.amount], [1500000, 1650000, 110, 9650]);
    assert.equal(lineOf(lines, 'Special (other)', 'Pay').detail, 'special ₹600');
    assert.equal(lineOf(lines, 'Kitty', 'Pay').detail, 'target ₹2 L · achieved ₹1.5 L (75%) · net ₹1.4 L ← paid on this · pay ₹4,200 − cut ₹300');
    assert.equal(lineOf(lines, 'Kitty', 'P2 · 16–31 Oct').detail, 'target ₹1 L · achieved ₹50k (50%) · net ₹-20k · cut −₹500 @2.5% (P1 slab)');
    assert.equal(lineOf(lines, 'Kitty', 'P2 · 16–31 Oct').amount, -500);
    assert.equal(lineOf(lines, 'Collection', 'Pay').amount, 1140);
    assert.equal(lineOf(lines, 'Scoring', 'Scoring result').detail, '76.5% · Weighted score across 2 active parameters');
    assert.equal(lineOf(lines, 'Scoring', 'Final incentive').detail, '₹13,761 · ₹15,290 × 90%');
    assert.match(lineOf(lines, 'Scoring', 'Mystery audit').detail, /^Rate-based · Manual number · calculated 15 · 88\.9% Below target · weight 20 · score 17\.8$/);
    assert.match(lineOf(lines, 'Scoring', 'Walk-ins').detail, /^Count-based · Actual 120 · Target 150 · 80% Below target/);
    /* A negative incentive is kept in full (owner 1-Oct-2026). */
    const kept = detailsOf({ ...asha(), base_incentive: -2000, total: -2000, scoring: { ...asha().scoring, payout_rate_applied: false } });
    assert.equal(lineOf(kept, 'Scoring', 'Payout rate').detail, '90% · Not applied to a negative incentive');
    assert.equal(lineOf(kept, 'Scoring', 'Final incentive').detail, '₹-2,000 · ₹-2,000 kept in full');
});

test('Details: a carry month carried / cut on the last cycle / not started, showrooms worked, bills with "+ N more", stale and reconcile notes, scorecard unread', () => {
    const lines = detailsOf(ravi());
    assert.equal(lines[0].head, 'Showrooms');
    assert.equal(lines[0].line, 'Worked in 2 showrooms this month');
    assert.match(lines[0].detail, /^QA1 1–12 Oct · QA2 13–31 Oct\. Sales, Kitty, collection and scoring are added up on emp code 0300/);
    assert.match(lineOf(lines, 'Kitty', 'P1 · 1–10 Oct').detail, /Final Value −₹6,000 → carried to P2$/);
    assert.match(lineOf(lines, 'Kitty', 'P2 · 11–20 Oct').detail, /Old Cycle Premature −₹6,000 · PreMature ₹51,000 · Final Value −₹9,000 → cut −₹900 @10%$/);
    const ahead = lineOf(lines, 'Kitty', 'P3 · 21–31 Oct');
    assert.equal(ahead.detail, 'target ₹40,000 · starts 21 Oct');
    assert.deepEqual([ahead.target, ahead.achieved, ahead.net, ahead.amount], [40000, null, null, null]);
    /* Plain spaces in the file (the panel keeps no-break spaces inside a group). */
    assert.equal(lines.some((line) => line.detail.includes(String.fromCharCode(160))), false);
    const bills = lines.filter((line) => line.head === 'Kitty on bill');
    assert.equal(bills.length, 4);
    assert.match(bills[1].detail, /split between 2 RSOs$/);
    assert.deepEqual([bills[3].line, bills[3].detail], ['More bills', '+ 101 more bills']);

    const stale = detailsOf({ ...asha(), heads: { kitty: { ...asha().heads.kitty, periods: undefined, periods_stale: true, reconcile: { periods_net: 140000, month_net: 150000 } } } });
    assert.deepEqual(stale.filter((line) => line.line === 'Note').map((line) => line.detail), [
        'Period data is syncing — showing the monthly figure for now (switches to period-wise automatically on the next sync).',
        '⚠ Period net ₹1.4 L ≠ month net ₹1.5 L — sync catch-up pending; verify before finalizing.',
    ]);
    const unread = detailsOf({ ...asha(), scoring: { unavailable: true }, scoring_unavailable: true, total: null });
    assert.equal(lineOf(unread, 'Scoring', 'Scorecard could not be read').detail.startsWith('The scored payout cannot be worked out'), true);
    assert.equal(unread.at(-1).detail, 'Actual — · Final — · Scorecard could not be read · payout on hold');
    assert.equal(unread.at(-1).amount, null);
});

test('Details: staff heads as the panel shows them, the 80% gate note and its if-met line', () => {
    const lines = detailsOf(manager(), HEAD_DEFS_STAFF);
    assert.deepEqual(lines.filter((line) => line.line.startsWith('Pay')).map((line) => line.head), ['Sale', 'Diamond', 'Antique / PJWS', 'Kitty']);
    assert.equal(lineOf(lines, 'Diamond', 'Condition').detail, '▼ store sale < 80%');
    assert.equal(lineOf(lines, 'Diamond', 'If met').detail, 'If store sale had reached 80%: ₹7,287 → ₹14,574 on today\'s figures · MMK needs ₹99,55,570 more');
    assert.equal(lineOf(lines, 'Kitty', 'Pay').detail, 'target ₹35 L · achieved ₹29.75 L (85%) · net ₹2.71 L ← paid on this · slab ₹2,710 @1%');
});

test('the Details sheet: one row per line, a blank row between people, numbers or blanks', () => {
    const sheet = payoutWorkbookSheets({ rows: [nimra(), asha()], headDefs: HEAD_DEFS_RSO, meta: META })[2];
    assert.deepEqual(sheet.columns.map((column) => column.header),
        ['Emp Code', 'Name', 'Showroom', 'Head', 'Line', 'Detail', 'Target (₹)', 'Achieved (₹)', 'Ach %', 'Net (₹)', 'Slab rate', 'Amount (₹)']);
    const blank = sheet.rows.findIndex((row) => row.length === 0);
    assert.equal(blank, detailsOf(nimra()).length);
    assert.deepEqual(sheet.rows[0].slice(0, 5), ['0255', 'Nimra', 'MMK', 'Diamond', 'Pay · −1 slab']);
    assert.deepEqual(sheet.rows[blank + 1].slice(0, 3), ['0012', 'Asha', 'QA1']);
    /* A share head has no target: blank, never 0. */
    assert.equal(sheet.rows[0][6], null);
});

/* ---------- the slab ladder ---------- */

test('Nimra-like Diamond ladder: each slab on ₹5,43,017, if reached with today\'s condition (−1) and with every condition met, ₹ to add on the top slab', () => {
    const whatIf = nimraWhatIf();
    const diamond = whatIf.heads[0];
    const part = diamond.parts[0];
    const rows = part.slabs.map((slab) => payoutLadderRowText(diamond, part, slab));
    assert.deepEqual(rows.map((row) => [row.slab, row.needs, row.rate, row.onValue]), [
        ['Slab 1', 'share ≥ 0%', '0.2%', '₹1,086'], ['Slab 2', 'share ≥ 5%', '0.25%', '₹1,358'],
        ['Slab 3', 'share ≥ 7.5%', '0.3%', '₹1,629'], ['Slab 4', 'share ≥ 10%', '0.35%', '₹1,901'],
    ]);
    assert.deepEqual(rows.map((row) => row.status), ['', 'paid today', 'reached (−1 slab)', '']);
    assert.deepEqual(rows[2].ifReached, { pays: 'pays ₹1,358 at Slab 2 (0.25%)', total: 'incentive ₹36,071' });
    assert.deepEqual(rows[2].ifReachedAllMet, { pays: 'pays ₹1,629', total: 'incentive ₹43,277' });
    assert.deepEqual(rows[3].ifReached, { pays: 'pays ₹1,629 at Slab 3 (0.3%)', total: 'incentive ₹36,343' });
    assert.equal(rows[3].reach, 'add ₹23,52,475 → pays ₹8,686 · incentive ₹43,400');
    assert.deepEqual(rows.slice(0, 3).map((row) => row.reach), ['', '', '']);
    const view = payoutLadderView(diamond, 'Diamond');
    assert.equal(view.cycles, false);
    assert.equal(view.hasMet, true);
    assert.equal(view.valueText, 'Paid on own sale less special-tag sale: ₹5,43,017 today.');
    assert.equal(view.blocks.length, 1);
    assert.equal(view.blocks[0].title, '');
    assert.deepEqual(view.blocks[0].rows.map((row) => [row.paid, row.reached]), [[false, false], [true, false], [false, true], [false, false]]);
});

test('Kitty cycles: one block per cycle with its Final Value; P3 (running) has ₹ to add, P1 / P2 (closed) do not', () => {
    const kitty = nimraWhatIf().heads[2];
    const view = payoutLadderView(kitty, 'Kitty');
    assert.equal(view.cycles, true);
    assert.equal(view.valueText, 'Paid on each cycle\'s Final Value; a cycle that has not started or is below zero pays no slab.');
    assert.deepEqual(view.blocks.map((block) => block.title),
        ['P1 · 1–10 Oct · Final Value ₹99,000', 'P2 · 11–20 Oct · Final Value ₹1,72,000', 'P3 · 21–31 Oct · Final Value ₹0 · running']);
    assert.deepEqual(view.blocks[0].rows.map((row) => row.onValue), ['₹2,970', '₹4,950', '₹8,415', '₹9,900']);
    assert.deepEqual(view.blocks[0].rows.map((row) => row.needs)[3], '≥ 150% of the cycle target');
    assert.deepEqual(view.blocks[0].rows.map((row) => row.status), ['', '', 'paid today', 'reached (−1 slab)']);
    assert.deepEqual(view.blocks[2].rows.map((row) => row.status), ['paid today', '', '', '']);
    assert.deepEqual(view.blocks[2].rows.map((row) => row.reach),
        ['', 'add ₹20,500 → pays ₹615 · incentive ₹36,686', 'add ₹41,000 → pays ₹2,050 · incentive ₹37,121', 'add ₹61,500 → pays ₹5,228 · incentive ₹41,299']);
    assert.equal(view.blocks.slice(0, 2).every((block) => block.rows.every((row) => row.reach === '')), true);
    /* A cycle not started and a cycle below zero. */
    const ahead = { ...kitty.parts[2], period: { ...kitty.parts[2].period, running: false, not_started: true }, value: null };
    assert.equal(payoutPartTitle(kitty, ahead), 'P3 · 21–31 Oct · starts 21 Oct');
    assert.deepEqual(Object.values(payoutLadderRowText(kitty, ahead, ahead.slabs[1])).slice(3, 6), ['—', '', '']);
    const below = { ...kitty.parts[1], value: -6000, negative: true, paid: null };
    assert.equal(payoutPartTitle(kitty, below), 'P2 · 11–20 Oct · Final Value −₹6,000, below zero: no slab pays');
    assert.equal(payoutLadderRowText(kitty, below, below.slabs[3]).onValue, '—');
    assert.equal(payoutLadderRowText(kitty, below, below.slabs[3]).status, 'reached');
});

test('Slab ladder sheet: every slab of every head and cycle, the if-reached and all-met columns, ₹ to add only on the running cycle', () => {
    const sheet = payoutWorkbookSheets({ rows: [nimra()], headDefs: HEAD_DEFS_RSO, meta: META })[3];
    assert.deepEqual(sheet.columns.map((column) => column.header), ['Emp Code', 'Name', 'Showroom', 'Head', 'Cycle', 'Slab', 'Needs', 'Rate',
        'Today\'s value (₹)', 'At this rate (₹)', 'Today', 'If reached: pays (₹)', 'If reached: incentive (₹)',
        'If reached, all conditions met: pays (₹)', 'If reached, all conditions met: incentive (₹)', '₹ to add', 'Then pays (₹)', 'Incentive then (₹)']);
    assert.deepEqual(sheet.top, [[PAYOUT_WHAT_IF_NOTE], ['As of 22 Oct 2026 (the month is still running)']]);
    assert.equal(sheet.rows.length, 4 + 4 + 3 * 4);
    const diamond = sheet.rows.filter((row) => row[3] === 'Diamond');
    assert.deepEqual(diamond.map((row) => row[9]), [1086.03, 1357.54, 1629.05, 1900.56]);
    assert.deepEqual(diamond[2], ['0255', 'Nimra', 'MMK', 'Diamond', null, 'Slab 3', 'share ≥ 7.5%', '0.3%', 543017, 1629.05, 'reached (−1 slab)',
        1357.54, NIMRA_TOTAL, 1629.05, 43277.2, null, null, null]);
    assert.deepEqual(diamond[3].slice(15), [2352475, 8686.48, 43400]);
    const kitty = sheet.rows.filter((row) => row[3] === 'Kitty');
    assert.deepEqual([...new Set(kitty.map((row) => row[4]))], ['P1 · 1–10 Oct', 'P2 · 11–20 Oct', 'P3 · 21–31 Oct']);
    assert.equal(kitty.filter((row) => row[4] !== 'P3 · 21–31 Oct').every((row) => row[15] === null), true);
    assert.deepEqual(kitty.filter((row) => row[4] === 'P3 · 21–31 Oct').map((row) => row[15]), [null, 20500, 41000, 61500]);
    /* Special tags and Kitty on bill have no ladder (owner: "special tag jese mt krna"). */
    assert.equal(sheet.rows.some((row) => /Special|Kitty on bill/.test(row[3])), false);
});

test('a flat ₹ slab, a staff Sale ladder on the showroom\'s sale, the scoring payout tiers on the ladder sheet', () => {
    const asl = asha().what_if.heads[0];
    const flat = payoutLadderRowText(asl, asl.parts[0], asl.parts[0].slabs[2]);
    assert.deepEqual([flat.needs, flat.rate, flat.onValue, flat.reach], ['≥ 120% of target', '₹2,000', '₹2,000', 'add ₹1,50,000 → pays ₹2,000 · incentive ₹8,361']);
    /* Every slab equal under "all conditions met" → one column. */
    assert.equal(payoutLadderView(asl, 'Diamond').hasMet, false);
    const sale = manager().what_if.heads[0];
    assert.equal(payoutLadderView(sale, 'Sale').valueText, 'Each slab pays a flat amount (the showroom\'s sale today: ₹9,40,44,430).');
    assert.equal(payoutLadderView(manager().what_if.heads[1], 'Diamond').valueText, 'Paid on the showroom\'s Diamond sale: ₹72,87,216 today.');

    const sheet = payoutWorkbookSheets({ rows: [asha()], headDefs: HEAD_DEFS_RSO, meta: META })[3];
    const tiers = sheet.rows.filter((row) => row[3] === 'Scoring payout');
    assert.deepEqual(tiers.map((row) => [row[5], row[6], row[7], row[8], row[9], row[10], row[12]]), [
        ['Tier 1', 'score 0%–90%', '90%', 15290, 13761, 'today', 13761],
        ['Tier 2', 'score 90.1%–100.99%', '100%', 15290, 15290, null, 15290],
        ['Tier 3', 'score 101% or more', '120%', 15290, 18348, null, 18348],
    ]);
    assert.deepEqual(payoutScoreTierText({ from_pct: 101, up_to_pct: null, payout_pct: 120, total: -2000, now: false }),
        { needs: 'score 101% or more', rate: '120%', total: '−₹2,000', now: '' });
});

test('nothing assumes a count: a 6-slab ladder and a Kitty month of 2 cycles render with no code change', () => {
    const row = nimra();
    const six = [[1, 0, 0.1], [2, 3, 0.15], [3, 5, 0.2], [4, 7, 0.25], [5, 9, 0.3], [6, 11, 0.4]];
    row.what_if.heads[0].parts = [ladderPart({ value: 543017, reached: 4, paid: 3, pay: 1086.03, slabs: six })];
    row.what_if.heads[2].parts = row.what_if.heads[2].parts.slice(0, 2).map((part) => ({ ...part, slabs: part.slabs.slice(0, 3) }));
    const diamond = payoutLadderView(row.what_if.heads[0], 'Diamond');
    assert.equal(diamond.blocks[0].rows.length, 6);
    assert.deepEqual(diamond.blocks[0].rows.map((item) => item.rate), ['0.1%', '0.15%', '0.2%', '0.25%', '0.3%', '0.4%']);
    assert.equal(payoutLadderView(row.what_if.heads[2], 'Kitty').blocks.length, 2);
    const sheet = payoutWorkbookSheets({ rows: [row], headDefs: HEAD_DEFS_RSO, meta: META })[3];
    assert.equal(sheet.rows.filter((item) => item[3] === 'Diamond').length, 6);
    assert.equal(sheet.rows.filter((item) => item[3] === 'Kitty').length, 2 * 3);
    /* A head key or gate metric this page does not know reads in words. */
    row.what_if.heads.push({ head: 'gold_coin', basis: 'own_target', measure: 'target', value_kind: 'new_kind', shift: { down: 0, up: 0 },
        parts: [ladderPart({ value: 1000, reached: 1, paid: 1, pay: 10, slabs: [[1, 0, 1]] })] });
    row.what_if.gates.push({ metric: 'store_gold_sale', category: null, dir: 'down', threshold_pct: 60, now_pct: 40, showrooms: ['MMK'], more: null, changes: [], total_from: 1, total_to: 1, gain: 0 });
    const more = payoutWorkbookSheets({ rows: [row], headDefs: HEAD_DEFS_RSO, meta: META });
    assert.equal(more[3].rows.filter((item) => item[3] === 'gold coin').length, 1);
    assert.equal(payoutLadderView(row.what_if.heads.at(-1), 'gold coin').valueText, 'Paid on today\'s value: ₹1,000 today.');
    assert.equal(more[4].rows.find((item) => /gold/.test(item[3]))[3], 'If store gold sale had reached 60%');
    assert.equal(more[4].rows.find((item) => /gold/.test(item[3]))[6], 'no head\'s pay changes on today\'s figures');
    assert.deepEqual(payoutGateInfo('store_gold_sale < 60%'), { dir: 'down', text: 'store gold sale was below 60% → slab down' });
});

/* ---------- if conditions met ---------- */

test('gate scenarios and Combined entries in words: condition, each head\'s change, the incentive then', () => {
    const whatIf = nimraWhatIf();
    const headLabels = Object.fromEntries(HEAD_DEFS_RSO.map((head) => [head.key, head.label]));
    assert.deepEqual(payoutGateScenarioText(whatIf.gates[0], { headLabels, heads: whatIf.heads }), {
        what: 'If store sale had reached 80% (now 72.1%; MMK needs ₹45,00,000 more)',
        effect: 'Diamond slab 0.25% → 0.3%: ₹1,358 → ₹1,629 · Antique / PJWS slab 0.2% → 0.25%: ₹11,479 → ₹14,348',
        result: 'Incentive ₹36,071 → ₹39,212 (+₹3,141) on today\'s figures',
    });
    assert.deepEqual(payoutGateScenarioText(whatIf.gates[1], { headLabels, heads: whatIf.heads }), {
        what: 'If your collection had reached 75% (now 60.5%; ₹30,000 more collection needed)',
        effect: 'Kitty P1 8.5% → 10%: ₹8,415 → ₹9,900 · Kitty P2 8.5% → 10%: ₹14,620 → ₹17,200',
        result: 'Incentive ₹36,071 → ₹40,136 (+₹4,065) on today\'s figures',
    });
    assert.equal(payoutCombinedText(whatIf.combined[0], { headLabels, heads: whatIf.heads }).what, 'If every condition were met');
    assert.equal(payoutCombinedText(whatIf.combined[0], { headLabels, heads: whatIf.heads }).result, 'Incentive ₹36,071 → ₹43,277 (+₹7,206)');
    assert.equal(payoutCombinedText(whatIf.combined[1], { headLabels, heads: whatIf.heads }).what, 'Top slab on every head, every condition met');
    assert.match(payoutCombinedText(whatIf.combined[1], { headLabels, heads: whatIf.heads }).effect, /^Diamond slab 0\.25% → 0\.35%: ₹1,358 → ₹1,901 · .* · Kitty P3 3% → 10%: ₹0 → ₹0$/);
    /* Scored: the best tier names its payout %, a flat slab reads in ₹, the figure before scoring is named. */
    const scored = asha().what_if;
    const best = payoutCombinedText(scored.combined[1], { headLabels, heads: scored.heads });
    assert.equal(best.what, 'Top slab on every head, every condition met, best scoring tier (payout 120%)');
    assert.equal(best.effect, 'Diamond slab 0.5% → ₹2,000: ₹8,000 → ₹2,000');
    assert.equal(best.result, 'Incentive ₹13,761 → ₹24,000 (+₹10,239) · before scoring ₹15,290 → ₹20,000');
    /* An up-condition not met today. */
    assert.equal(payoutGateScenarioText(scored.gates[0], { headLabels, heads: scored.heads }).what,
        'If showroom Kitty had reached 110% (one slab up) (now 95%; QA1 needs ₹25,000 more)');
    /* Gain 0 is still listed: "kitna earn hota". */
    assert.equal(payoutGateScenarioText({ ...whatIf.gates[0], changes: [], total_to: NIMRA_TOTAL, base_to: NIMRA_TOTAL, gain: 0 }).result, 'Incentive stays ₹36,071');
    /* A store category gate and a pooled showroom. */
    assert.equal(payoutGateScenarioText({ metric: 'store_category_sale', category: 'diamond', dir: 'down', threshold_pct: 80, showrooms: ['MMK'], changes: [] }).what,
        'If MMK\'s Diamond sale had reached 80% of target');
    assert.equal(payoutGateScenarioText({ metric: 'store_total_sale', dir: 'down', threshold_pct: 80, showrooms: ['QA1', 'QA2'], more: 1000, changes: [] }).what,
        'If store sale (QA1 + QA2) had reached 80% (QA1 + QA2 needs ₹1,000 more)');
});

test('the if-met line under a gate note is matched by metric, threshold and category; a note with no scenario adds nothing', () => {
    const row = nimra();
    assert.equal(payoutGateIfMetLine('store_total_sale < 80%', 'diamond', row.heads.diamond, row.what_if),
        'If store sale had reached 80%: ₹1,358 → ₹1,629 on today\'s figures · MMK needs ₹45,00,000 more');
    assert.equal(payoutGateIfMetLine('store_total_sale < 60%', 'diamond', row.heads.diamond, { gates: [] }), null);
    assert.equal(payoutGateIfMetLine('kitty_vs_store_kitty ≥ 110% ↑1', 'kitty', row.heads.kitty, row.what_if), null);
    assert.equal(payoutGateIfMetLine('store_total_sale < 80%', 'diamond', row.heads.diamond, null), null);
    const category = { gates: [
        { metric: 'store_category_sale', category: 'antique', dir: 'down', threshold_pct: 80, showrooms: ['MMK'], changes: [{ head: 'antique', from: 1, to: 2 }] },
        { metric: 'store_category_sale', category: 'diamond', dir: 'down', threshold_pct: 80, showrooms: ['MMK'], changes: [{ head: 'diamond', from: 10, to: 20 }] },
    ] };
    assert.equal(payoutGateIfMetLine('store_category_sale < 80%', 'diamond', { total: 10 }, category), 'If MMK\'s Diamond sale had reached 80% of target: ₹10 → ₹20 on today\'s figures');
    /* Only an exact match: the server lists a scenario only for a condition not met today, so a MET up note (Diamond's
       "store sale ≥ 100% → slab up") never borrows the up scenario of another, higher threshold on the same measure (Antique's
       110%), and a down note never borrows another threshold's scenario. Each of two down thresholds gets its own. */
    const upTwo = { gates: [{ metric: 'store_total_sale', category: null, dir: 'up', threshold_pct: 110, now_pct: 105, showrooms: ['MMK'], more: 100000,
        changes: [{ head: 'antique', period_no: null, from: 100, to: 200, slab_from: 1, slab_to: 2 }], total_from: 1000, total_to: 1100, gain: 100 }] };
    assert.equal(payoutGateIfMetLine('store_total_sale ≥ 100% ↑1', 'diamond', { total: 1629 }, upTwo), null);
    assert.equal(payoutGateIfMetLine('store_total_sale ≥ 110% ↑1', 'antique', { total: 200 }, upTwo), null);
    const downTwo = { gates: [
        { metric: 'store_total_sale', dir: 'down', threshold_pct: 80, showrooms: ['MMK'], changes: [{ head: 'diamond', from: 10, to: 20 }] },
        { metric: 'store_total_sale', dir: 'down', threshold_pct: 60, showrooms: ['MMK'], changes: [{ head: 'diamond', from: 10, to: 15 }] },
    ] };
    assert.equal(payoutGateIfMetLine('store_total_sale < 60%', 'diamond', { total: 10 }, downTwo), 'If store sale had reached 60%: ₹10 → ₹15 on today\'s figures');
    assert.equal(payoutGateIfMetLine('store_total_sale < 80%', 'diamond', { total: 10 }, downTwo), 'If store sale had reached 80%: ₹10 → ₹20 on today\'s figures');
    assert.equal(payoutGateIfMetLine('store_total_sale < 70%', 'diamond', { total: 10 }, downTwo), null);
    /* A condition that does not move this head on today's figures says so. */
    assert.equal(payoutGateIfMetLine('store_total_sale < 80%', 'kitty', { total: 500 }, row.what_if), 'If store sale had reached 80%: stays ₹500 · MMK needs ₹45,00,000 more');
    /* The head's whole amount, as its card shows it: slab ₹8,000 + tag bonus ₹450 + special ₹1,200 = ₹9,650; the slab moves to ₹9,000 and the
       bonus to ₹900. A Kitty cut that the condition lifts adds back. */
    const bonus = { gates: [{ metric: 'store_total_sale', dir: 'down', threshold_pct: 80, showrooms: ['QA1'], changes: [
        { head: 'diamond', period_no: null, from: 8000, to: 9000, slab_from: 1, slab_to: 2, rate_from: 0.5, rate_to: 0.6, bonus_from: 450, bonus_to: 900 },
        { head: 'kitty', period_no: 2, from: 0, to: 0, slab_from: 1, slab_to: 2, rate_from: 2.5, rate_to: 4, cut_from: 500, cut_to: 0 },
    ] }] };
    assert.equal(payoutGateIfMetLine('store_total_sale < 80%', 'diamond', { total: 9650 }, bonus), 'If store sale had reached 80%: ₹9,650 → ₹11,100 on today\'s figures');
    assert.equal(payoutGateIfMetLine('store_total_sale < 80%', 'kitty', { total: 3900 }, bonus), 'If store sale had reached 80%: ₹3,900 → ₹4,400 on today\'s figures');
    assert.equal(payoutGateScenarioText(bonus.gates[0], { headLabels: { diamond: 'Diamond', kitty: 'Kitty' } }).effect,
        'Diamond slab 0.5% → 0.6%: ₹8,000 → ₹9,000, tag bonus ₹450 → ₹900 · Kitty P2 2.5% → 4%: ₹0 → ₹0, cut ₹500 → ₹0');
});

test('If conditions met sheet: one row per gate scenario, then one per Combined entry', () => {
    const sheet = payoutWorkbookSheets({ rows: [nimra(), asha()], headDefs: HEAD_DEFS_RSO, meta: META })[4];
    assert.deepEqual(sheet.columns.map((column) => column.header),
        ['Emp Code', 'Name', 'Showroom', 'Condition', 'Now', 'Needs (₹ to add)', 'Change', 'Incentive now (₹)', 'Incentive then (₹)', 'Gain (₹)']);
    assert.deepEqual(sheet.rows.map((row) => [row[1], row[3]]), [
        ['Nimra', 'If store sale had reached 80%'],
        ['Nimra', 'If your collection had reached 75%'],
        ['Nimra', 'If every condition were met'],
        ['Nimra', 'Top slab on every head, every condition met'],
        ['Asha', 'If showroom Kitty had reached 110% (one slab up)'],
        ['Asha', 'Top slab on every head, every condition met'],
        ['Asha', 'Top slab on every head, every condition met, best scoring tier (payout 120%)'],
    ]);
    assert.deepEqual(sheet.rows[0].slice(4), ['72.1%', 4500000,
        'Diamond slab 0.25% → 0.3%: ₹1,358 → ₹1,629 · Antique / PJWS slab 0.2% → 0.25%: ₹11,479 → ₹14,348', NIMRA_TOTAL, 39212.2, 3141.14]);
    assert.deepEqual(sheet.rows[2].slice(4, 6), [null, null]);
    assert.equal(sheet.rows[3][9], 10347.28);
});

test('the what-if sheets say why they are empty: a finalized month, a scorecard not read, a person not re-checked', () => {
    const snapshot = [{ ...nimra(), what_if: undefined }, { ...asha(), what_if: undefined }];
    /* Only an admin has "View live" on the page, so only the admin's file points there; an RSO or a manager is not sent to a
       button they do not have. */
    const finalized = payoutWorkbookSheets({ rows: snapshot, headDefs: HEAD_DEFS_RSO, meta: META, finalized: true, canViewLive: true });
    assert.deepEqual(finalized[3].rows, [['Worked out on live figures only: use View live on the page.']]);
    assert.deepEqual(finalized[4].rows, [['Worked out on live figures only: use View live on the page.']]);
    assert.equal(finalized[3].top, undefined);
    const notAdmin = payoutWorkbookSheets({ rows: snapshot, headDefs: HEAD_DEFS_RSO, meta: META, finalized: true, isRso: true });
    assert.deepEqual(notAdmin[3].rows, [['Worked out on live figures only, and this month is finalized.']]);
    assert.deepEqual(notAdmin[4].rows, [['Worked out on live figures only, and this month is finalized.']]);
    assert.equal(payoutWhatIfMissingText({ rows: snapshot, finalized: true }), 'Worked out on live figures only, and this month is finalized.');
    const page = fs.readFileSync(new URL('../src/pages/targets/RsoIncentivePayout.jsx', import.meta.url), 'utf8');
    assert.match(page, /\{isAdmin && data\?\.finalized && <Button label=\{\s*live \? 'View saved' : 'View live'\}/);
    assert.match(page, /finalized: Boolean\(data\?\.finalized && !live\), canViewLive: isAdmin \}\)/);
    assert.equal(payoutWhatIfMissingText({ rows: [{ ...asha(), what_if: undefined, scoring_unavailable: true }] }),
        'The scorecard could not be read, so nothing is worked out for this month. Refresh to try again.');
    assert.equal(payoutWhatIfMissingText({ rows: snapshot }), 'Not worked out for this payout. Refresh to try again.');
    /* One row without its what-if beside one with: that person's line says why. */
    const mixed = payoutWorkbookSheets({ rows: [nimra(), ravi()], headDefs: HEAD_DEFS_RSO, meta: META });
    assert.deepEqual(mixed[3].rows.at(-1), ['0300', 'Ravi', 'Unassigned', 'Not worked out for this person: the figures could not be re-checked to the paisa.']);
    assert.deepEqual(mixed[4].rows.at(-1), ['0300', 'Ravi', 'Unassigned', 'Not worked out for this person: the figures could not be re-checked to the paisa.']);
    /* A past month: no "still running". */
    const past = nimra();
    past.what_if.running = false;
    assert.deepEqual(payoutWorkbookSheets({ rows: [past], headDefs: HEAD_DEFS_RSO, meta: META })[3].top[1], ['As of 22 Oct 2026']);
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
    /* Ladder and if-met render from the arrays they get; the ladder is built only while open and leaves the Tab order with its row. */
    assert.match(source, /const view = open \? payoutLadderView\(ladder, label\) : null;/);
    assert.match(source, /tabIndex=\{rowOpen === false \? -1 : undefined\} onClick=\{\(\) => setOpen\(\(value\) => !value\)\}>\s*<span className="tva-mini__pmid">Slab ladder<\/span>/);
    assert.match(source, /\{view\.blocks\.map\(\(block\) => <LadderTable/);
    assert.match(source, /\{hasMet && <th scope="col" className="is-num">If reached, all conditions met<\/th>\}/);
    assert.match(source, /combined\.map\(\(entry, index\) =>/);
});

test('a Kitty month\'s cycle tables line up column for column: set widths per column, Today takes the rest, the phone stack ignores them', () => {
    const source = fs.readFileSync(new URL('../src/pages/targets/RsoIncentivePayout.jsx', import.meta.url), 'utf8');
    const css = fs.readFileSync(new URL('../src/anvatrix/targets-bridge.css', import.meta.url), 'utf8');
    /* One <col> per column, in the head's order, the all-met column under the same rule as its <th>. */
    const table = source.slice(source.indexOf('const LadderTable = '), source.indexOf('const SlabLadder = '));
    const cols = [...table.matchAll(/(\{hasMet && )?<col className="tva-ladder__col--([a-z]+)" \/>/g)].map((m) => `${m[1] ? 'hasMet:' : ''}${m[2]}`);
    assert.deepEqual(cols, ['slab', 'needs', 'rate', 'fig', 'if', 'hasMet:if', 'today']);
    const heads = [...table.matchAll(/<th scope="col"/g)].length;
    assert.equal(heads, cols.length, 'one <col> per column head');
    /* Every column but Today has a set width; the table is laid out from them, not from each table's own words. */
    assert.match(css, /\.tgx \.tva-ladder__table \{ table-layout: fixed; \}/);
    for (const name of ['slab', 'needs', 'rate', 'fig', 'if']) assert.match(css, new RegExp(`\\.tgx \\.tva-ladder__col--${name} \\{ width: \\d+%; \\}`));
    assert.doesNotMatch(css, /\.tva-ladder__col--today \{/);
    const widths = Object.fromEntries([...css.matchAll(/\.tva-ladder__col--([a-z]+) \{ width: (\d+)%; \}/g)].map((m) => [m[1], Number(m[2])]));
    const withMet = widths.slab + widths.needs + widths.rate + widths.fig + 2 * widths.if;
    assert.ok(withMet <= 80, `Today keeps at least a fifth of the width with the all-met column (set columns take ${withMet}%)`);
    /* Up to 767px each slab stacks into a block: the column widths do not apply there. */
    const phone = css.slice(css.indexOf('@media (max-width: 767px) {', css.indexOf('.tva-ladder__col--slab')));
    assert.match(phone.slice(0, phone.indexOf('\n}')), /\.tgx \.tva-ladder__table colgroup \{ display: none; \}/);
});

/* ---------- the file itself opens ---------- */

const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url));
const XLSX = (() => { try { return backendRequire('xlsx'); } catch { return null; } })();

test('the five sheets build into an .xlsx that SheetJS reads back, figures as numbers and codes as text', { skip: XLSX ? false : 'SheetJS (xlsx) is not installed in backend/node_modules' }, async () => {
    const sheets = payoutWorkbookSheets({ rows: [nimra(), asha(), ravi()], headDefs: HEAD_DEFS_RSO, meta: META, tabLabel: 'RSO', unit: 'RSO' });
    const bytes = await buildXlsx({ sheets });
    const book = XLSX.read(bytes, { type: 'array' });
    assert.deepEqual(book.SheetNames, PAYOUT_WORKBOOK_SHEET_NAMES);
    const grid = (name) => XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, defval: null, raw: true });
    const payout = grid('Payout');
    assert.equal(payout[1][0], '0255');
    assert.equal(payout[2][0], '0012');
    assert.equal(typeof payout[1][3], 'number');
    const ladder = grid('Slab ladder');
    assert.equal(ladder[0][0], PAYOUT_WHAT_IF_NOTE);
    assert.equal(ladder[2][0], 'Emp Code');
    const nimraDiamond = ladder.filter((row) => row[1] === 'Nimra' && row[3] === 'Diamond');
    assert.deepEqual(nimraDiamond.map((row) => row[9]), [1086.03, 1357.54, 1629.05, 1900.56]);
    const details = grid('Details');
    assert.equal(details.find((row) => row[4] === 'If met')[5], 'If store sale had reached 80%: ₹1,358 → ₹1,629 on today\'s figures · MMK needs ₹45,00,000 more');
});
