import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { toReportCsv } from '../src/utils/csv.js';
import { payoutReportColumns, payoutReportCsv } from '../src/pages/targets/targetEditorModel.js';
import {
    PAYOUT_MONTH_OVER_TEXT, PAYOUT_WHAT_IF_NOTE, PAYOUT_WORKBOOK_SHEET_NAMES, payoutCouldGet, payoutDetailLines, payoutGateInfo, payoutGateLabel,
    payoutGateNeedsText, payoutHeadWhatIf, payoutLiveWhatIf, payoutReportInfoRows, payoutWhatIfMissingText, payoutWindowLabel, payoutWorkbookSheets,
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
   you could get", only while the month is running; the Excel's what-if
   sheets are "What you could get" and "Slab table". The what-if figures are
   the server's (row.what_if); these fixtures are hand-made in its shape,
   with the figures of the owner's approved design. */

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

/* ---------- the five sheets ---------- */

test('the workbook has the five sheets in order; Report info is the CSV report block as Field / Value', () => {
    const rows = [nimra(), asha()];
    const sheets = payoutWorkbookSheets({ rows, headDefs: HEAD_DEFS_RSO, meta: META, tabLabel: 'RSO', unit: 'RSO', isRso: true });
    assert.deepEqual(sheets.map((sheet) => sheet.name), PAYOUT_WORKBOOK_SHEET_NAMES);
    assert.deepEqual(PAYOUT_WORKBOOK_SHEET_NAMES, ['Report info', 'Payout', 'Details', 'What you could get', 'Slab table']);
    const csvMeta = payoutReportCsv({ rows, headDefs: HEAD_DEFS_RSO, meta: META }).csv.split('\n\n')[0].split('\n').map((line) => parseCsvLine(line));
    const info = sheets[0].rows;
    /* Every CSV block line, in its order, without the '# '; then the sheet list. */
    assert.deepEqual(info.slice(0, csvMeta.length), csvMeta.map(([key, value]) => [key.replace(/^# /, ''), value]));
    assert.deepEqual(info.at(-1), ['Sheets', 'Payout · Details · What you could get · Slab table']);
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

test('Details: a showroom-share head with its condition (round 2: no "If … had reached" line); Kitty carry cycles; bills; no scoring', () => {
    const lines = detailsOf(nimra());
    const diamond = lineOf(lines, 'Diamond', 'Pay · −1 slab');
    assert.equal(diamond.detail, 'showroom share 7.74% (Diamond ₹72,87,216 of total sale ₹9,40,44,430) · own sale ₹5,43,017 · slab ₹1,358 @0.25%');
    assert.deepEqual([diamond.target, diamond.achieved, diamond.ach, diamond.rate, diamond.amount], [null, 543017, 7.74, 0.25, 1357.54]);
    const diamondLines = lines.filter((line) => line.head === 'Diamond').map((line) => [line.line, line.detail]);
    assert.deepEqual(diamondLines.slice(1), [['Condition', '▼ Store sale was below 80% → slab down']]);
    /* Round 2: the what-if has sheets of its own; Details keeps the panel's lines only. */
    assert.equal(lines.some((line) => line.line === 'If met' || /had reached|reaches/.test(line.detail)), false);
    assert.equal(lineOf(lines, 'Kitty', 'P1 · 1–10 Oct').detail,
        'target ₹41,000 · New Value ₹1,25,000 (304.9%) · Old Cycle Premature ₹0 · PreMature ₹26,000 · Final Value ₹99,000 → slab 8.5%');
    assert.equal(lineOf(lines, 'Kitty', 'P1 · 1–10 Oct').amount, 8415);
    assert.deepEqual(lines.filter((line) => line.head === 'Kitty on bill').map((line) => [line.line, line.amount]),
        [['Pay', 200], ['Bill 6851 · MMK · 3 Oct', 100], ['Bill 6902 · MMK · 12 Oct', 100]]);
    assert.equal(lineOf(lines, 'Kitty on bill', 'Pay').detail, '2 bills with an upsell of 50% or more · Gold Plain 2 bills ₹200');
    assert.equal(lineOf(lines, 'Kitty on bill', 'Bill 6851 · MMK · 3 Oct').detail, 'bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain');
    assert.deepEqual([lines.at(-2).head, lines.at(-2).line, lines.at(-2).detail], ['Scoring', 'Scoring unavailable', 'No active scoring parameters were returned for this payout.']);
    assert.deepEqual([lines.at(-1).line, lines.at(-1).detail, lines.at(-1).amount], ['Total', 'Actual ₹36,071 · Final ₹36,071', NIMRA_TOTAL]);
    /* With or without a what-if, the same lines. */
    const plain = detailsOf({ ...nimra(), what_if: undefined });
    assert.deepEqual(plain, lines);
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

test('Details: staff heads as the panel shows them and the 80% gate note', () => {
    const lines = detailsOf(manager(), HEAD_DEFS_STAFF);
    assert.deepEqual(lines.filter((line) => line.line.startsWith('Pay')).map((line) => line.head), ['Sale', 'Diamond', 'Antique / PJWS', 'Kitty']);
    assert.equal(lineOf(lines, 'Diamond', 'Condition').detail, '▼ store sale < 80%');
    assert.equal(lines.some((line) => line.line === 'If met'), false);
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
    assert.equal(sale.rows[2].note, 'Top slab · Then pays (store sale below 80%, so 1 slab down)');
    /* An up condition met today: the extra is paid a slab higher than the slab it reaches. */
    const upPart = ladderPart({ value: 500000, reached: 1, paid: 2, pay: 1000, slabs: [[1, 0, 0.1], [2, 80, 0.2], [3, 90, 0.3], [4, 100, 0.4]],
        perSlab: (no) => (no === 3 ? { more: 100000, pays_after: 2400 } : no === 4 ? { more: 200000, pays_after: 2800 } : {}) });
    const up = payoutHeadWhatIf(one(upPart, ['collection ≥ 100% ↑1'], { down: 0, up: 1 }), 'sale', 'Sale');
    assert.equal(up.nextLine, 'Next slab: MMK sells ₹1,00,000 more → Sale pays ₹2,400 at 0.4% (collection reached 100%, so 1 slab up)');
    /* The top slab is clamped: ₹2,800 is 0.4% of ₹7,00,000, the slab itself, so no words. */
    assert.equal(up.rows[3].moved, null);
    assert.equal(up.rows[3].note, 'Top slab');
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
    assert.equal(up.rows[2].note, 'You get this now (top slab)');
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
    const sheet = payoutWorkbookSheets({ rows: [row], headDefs: HEAD_DEFS_RSO, meta: META })[3];
    assert.deepEqual(sheet.columns.slice(4).map((column) => column.header), ['If store sale reaches 80% (₹)', 'If collection reaches 75% (₹)',
        'If showroom Kitty reaches 80% (₹)', 'If all conditions are met (₹)', 'If every head reaches its top slab (₹)']);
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
    const over = payoutWorkbookSheets({ rows: [past], headDefs: HEAD_DEFS_RSO, meta: META });
    assert.deepEqual(over[3].rows, [[PAYOUT_MONTH_OVER_TEXT]]);
    assert.deepEqual(over[4].rows, [[PAYOUT_MONTH_OVER_TEXT]]);
    assert.equal(over[3].top, undefined);
    assert.equal(PAYOUT_MONTH_OVER_TEXT, 'This month is over, so there is nothing more to reach.');
    /* The server sends no key for a month over: the page says the month is over. It is said first, before "finalized". */
    const snapshot = [{ ...nimra(), what_if: undefined }, { ...asha(), what_if: undefined }];
    assert.equal(payoutWhatIfMissingText({ rows: snapshot, monthOver: true, finalized: true, canViewLive: true }), PAYOUT_MONTH_OVER_TEXT);
    assert.deepEqual(payoutWorkbookSheets({ rows: snapshot, headDefs: HEAD_DEFS_RSO, meta: META, monthOver: true })[4].rows, [[PAYOUT_MONTH_OVER_TEXT]]);
    /* Finalized while the month runs: only an admin has "View live", so only the admin's file points there. */
    const finalized = payoutWorkbookSheets({ rows: snapshot, headDefs: HEAD_DEFS_RSO, meta: META, finalized: true, canViewLive: true });
    assert.deepEqual(finalized[3].rows, [['Worked out on live figures only: use View live on the page.']]);
    assert.deepEqual(finalized[4].rows, [['Worked out on live figures only: use View live on the page.']]);
    const notAdmin = payoutWorkbookSheets({ rows: snapshot, headDefs: HEAD_DEFS_RSO, meta: META, finalized: true, isRso: true });
    assert.deepEqual(notAdmin[3].rows, [['Worked out on live figures only, and this month is finalized.']]);
    assert.equal(payoutWhatIfMissingText({ rows: [{ ...asha(), what_if: undefined, scoring_unavailable: true }] }),
        'The scorecard could not be read, so nothing is worked out for this month. Refresh to try again.');
    assert.equal(payoutWhatIfMissingText({ rows: snapshot }), 'Not worked out for this payout. Refresh to try again.');
    /* One row without its what-if beside one with: that person's line says why, and the row shows nothing new. */
    assert.equal(payoutHeadWhatIf(ravi(), 'kitty', 'Kitty'), null);
    assert.equal(payoutCouldGet(ravi()), null);
    /* Review 22-Oct-2026: plain words, no "re-checked to the paisa" or "slab-based head". */
    const mixed = payoutWorkbookSheets({ rows: [nimra(), ravi()], headDefs: HEAD_DEFS_RSO, meta: META });
    const noLadder = { ...nimra(), what_if: { ...nimra().what_if, heads: [] } };
    assert.deepEqual(payoutWorkbookSheets({ rows: [noLadder], headDefs: HEAD_DEFS_RSO, meta: META, tabLabel: 'RSO' })[4].rows, [['No head on this RSO payout has slabs.']]);
    for (const sheet of [...mixed.slice(3), ...payoutWorkbookSheets({ rows: [noLadder], headDefs: HEAD_DEFS_RSO, meta: META })]) {
        assert.equal(sheet.rows.flat().some((cell) => /paisa|re-checked|slab-based/.test(String(cell ?? ''))), false, sheet.name);
    }
    assert.deepEqual(mixed[3].rows.at(-1), ['0300', 'Ravi', 'Unassigned', 'Not worked out for this person.']);
    assert.deepEqual(mixed[4].rows.at(-1), ['0300', 'Ravi', 'Unassigned', 'Not worked out for this person.']);
    const page = fs.readFileSync(new URL('../src/pages/targets/RsoIncentivePayout.jsx', import.meta.url), 'utf8');
    assert.match(page, /\{isAdmin && data\?\.finalized && <Button label=\{\s*live \? 'View saved' : 'View live'\}/);
    assert.match(page, /finalized: Boolean\(data\?\.finalized && !live\), canViewLive: isAdmin, monthOver: month < currentMonth\(\) \}\)/);
});

/* ---------- round 2: the two what-if sheets ---------- */

test('"What you could get" sheet: the note and the as-of day on top, Now and one column per box line, one row per person, whole rupees, blanks', () => {
    const sheet = payoutWorkbookSheets({ rows: [nimraScored(), asha()], headDefs: HEAD_DEFS_RSO, meta: META })[3];
    assert.equal(sheet.name, 'What you could get');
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
});

test('"Slab table" sheet: every slab of each month-level head, the running Kitty cycle only, the marker words without the arrow, ₹ to add and then pays', () => {
    const sheet = payoutWorkbookSheets({ rows: [nimraScored()], headDefs: HEAD_DEFS_RSO, meta: META })[4];
    assert.equal(sheet.name, 'Slab table');
    assert.deepEqual(sheet.columns.map((column) => column.header), ['Emp Code', 'Name', 'Showroom', 'Head', 'Cycle', 'Slab', 'On today\'s value (₹)', 'Note',
        'Add more to reach (₹)', 'Then pays (₹)']);
    assert.deepEqual(sheet.top, [[PAYOUT_WHAT_IF_NOTE], ['As of 22 Oct 2026']]);
    assert.deepEqual(sheet.rows.map((row) => row.slice(3)), [
        ['Diamond', null, '0.2%', 1086, null, null, null],
        ['Diamond', null, '0.25%', 1358, 'You get this now', null, null],
        ['Diamond', null, '0.3%', 1629, 'If store sale reaches 80%', null, null],
        /* Review 22-Oct-2026: "Then pays" beside a slab it is not paid at says which slab and why. */
        ['Diamond', null, '0.35%', 1901, 'Top slab · Then pays at 0.3% (store sale below 80%, so 1 slab down)', 2352475, 8686],
        ['Antique / PJWS', null, '0.15%', 8609, null, null, null],
        ['Antique / PJWS', null, '0.2%', 11479, 'You get this now', null, null],
        ['Antique / PJWS', null, '0.25%', 14348, 'If store sale reaches 80%', null, null],
        ['Antique / PJWS', null, '0.3%', 17218, 'Top slab', 1234567, 21021],
        ['Kitty', 'P3 · 21–31 Oct', '3%', 0, 'You get this now', null, null],
        ['Kitty', 'P3 · 21–31 Oct', '5%', 0, 'Then pays at 3% (collection below 75%, so 1 slab down)', 20500, 615],
        ['Kitty', 'P3 · 21–31 Oct', '8.5%', 0, 'Then pays at 5% (collection below 75%, so 1 slab down)', 41000, 2050],
        ['Kitty', 'P3 · 21–31 Oct', '10%', 0, 'Top slab · Then pays at 8.5% (collection below 75%, so 1 slab down)', 61500, 5228],
    ]);
    /* Special tags and Kitty on bill have no ladder (owner: "special tag jese mt krna"). */
    assert.equal(sheet.rows.some((row) => /Special|Kitty on bill/.test(row[3])), false);
    /* Staff: the flat Sale slabs in ₹. */
    const staff = payoutWorkbookSheets({ rows: [manager()], headDefs: HEAD_DEFS_STAFF, meta: META })[4];
    assert.deepEqual(staff.rows.map((row) => row.slice(3)), [
        ['Sale', null, '₹5,000', 5000, 'You get this now', null, null],
        ['Sale', null, '₹10,000', 10000, 'Top slab', 22955570, 10000],
        ['Diamond', null, '0.1%', 7287, 'You get this now', null, null],
        ['Diamond', null, '0.2%', 14574, 'If store sale reaches 80% (top slab)', null, null],
    ]);
});

test('nothing assumes a count: a 6-slab ladder and a Kitty month of 2 cycles render with no code change', () => {
    const row = nimra();
    const six = [[1, 0, 0.1], [2, 3, 0.15], [3, 5, 0.2], [4, 7, 0.25], [5, 9, 0.3], [6, 11, 0.4]];
    row.what_if.heads[0].parts = [ladderPart({ value: 543017, reached: 4, paid: 3, pay: 1086.03, slabs: six,
        perSlab: (no) => (no > 4 ? { more: [0, 0, 0, 0, 0, 900000, 2000000][no], pays_after: [0, 0, 0, 0, 0, 4329.05, 10172.07][no] } : {}) })];
    row.what_if.gates[0].changes[0] = { head: 'diamond', period_no: null, from: 1086.03, to: 1357.54, slab_from: 3, slab_to: 4, rate_from: 0.2, rate_to: 0.25 };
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
    const sheet = payoutWorkbookSheets({ rows: [row], headDefs: HEAD_DEFS_RSO, meta: META })[4];
    assert.equal(sheet.rows.filter((item) => item[3] === 'Diamond').length, 6);
    assert.deepEqual(sheet.rows.filter((item) => item[3] === 'Kitty').map((item) => item[4]), ['P2 · 16–31 Oct', 'P2 · 16–31 Oct', 'P2 · 16–31 Oct']);
    /* A head key or a value this page does not know reads in words. */
    row.what_if.heads.push({ head: 'gold_coin', basis: 'own_target', measure: 'target', value_kind: 'new_kind', shift: { down: 0, up: 0 },
        parts: [ladderPart({ value: 1000, reached: 1, paid: 1, pay: 10, slabs: [[1, 0, 1]] })] });
    row.heads.gold_coin = { total: 10, gates: [] };
    const coin = payoutHeadWhatIf(row, 'gold_coin');
    assert.deepEqual([coin.valueLine, coin.nowLine, coin.amountHeader, coin.nextLine], ['gold coin value: ₹1,000', 'You get 1% now', 'On today\'s value', 'You are on the top slab.']);
    assert.equal(payoutWorkbookSheets({ rows: [row], headDefs: HEAD_DEFS_RSO, meta: META })[4].rows.filter((item) => item[3] === 'gold coin').length, 1);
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

test('the five sheets build into an .xlsx that SheetJS reads back, figures as numbers and codes as text', { skip: XLSX ? false : 'SheetJS (xlsx) is not installed in backend/node_modules' }, async () => {
    const sheets = payoutWorkbookSheets({ rows: [nimraScored(), asha(), ravi()], headDefs: HEAD_DEFS_RSO, meta: META, tabLabel: 'RSO', unit: 'RSO' });
    const bytes = await buildXlsx({ sheets });
    const book = XLSX.read(bytes, { type: 'array' });
    assert.deepEqual(book.SheetNames, PAYOUT_WORKBOOK_SHEET_NAMES);
    const grid = (name) => XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, defval: null, raw: true });
    const payout = grid('Payout');
    assert.equal(payout[1][0], '0255');
    assert.equal(payout[2][0], '0012');
    assert.equal(typeof payout[1][3], 'number');
    const could = grid('What you could get');
    assert.equal(could[0][0], PAYOUT_WHAT_IF_NOTE);
    assert.equal(could[1][0], 'As of 22 Oct 2026');
    assert.deepEqual(could[2].slice(0, 5), ['Emp Code', 'Name', 'Showroom', 'Now (₹)', 'If store sale reaches 80% (₹)']);
    assert.deepEqual(could[3].slice(0, 6), ['0255', 'Nimra', 'MMK', 36071, 39212, 40136]);
    assert.deepEqual(could.at(-1).slice(0, 4), ['0300', 'Ravi', 'Unassigned', 'Not worked out for this person.']);
    const slab = grid('Slab table');
    assert.deepEqual(slab.filter((row) => row[1] === 'Nimra' && row[3] === 'Diamond').map((row) => [row[5], row[6], row[7]]),
        [['0.2%', 1086, null], ['0.25%', 1358, 'You get this now'], ['0.3%', 1629, 'If store sale reaches 80%'],
            ['0.35%', 1901, 'Top slab · Then pays at 0.3% (store sale below 80%, so 1 slab down)']]);
    const details = grid('Details');
    assert.equal(details.some((row) => row[4] === 'If met'), false);
});
