/* PAY-01 (owner decision 25-Sep-2026): when the scorecard cannot be read, a
 * payout row's face shows "—" - never the pre-scoring ₹ - with a note that the
 * scorecard could not be read and the payout is on hold. The Cursor redesign
 * printed base_incentive (₹5,000) under "Actual" on the collapsed row.
 *   node --test web/test/payout-row-face.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { payoutRowFace, payoutRs, PAYOUT_ON_HOLD_NOTE, scorecardUnreadable } from '../src/pages/targets/payoutRowFace.js';
import { payoutCarryAmount, payoutCarryWindowText, payoutKittyCarries } from '../src/pages/targets/targetEditorModel.js';

test('an unreadable scorecard: every amount column is "—", never the pre-scoring ₹, and the row says the payout is on hold', () => {
    /* The engine's shape (targets.service.js): total null, base_incentive kept under its own name. */
    const row = { total: null, base_incentive: 5000, scoring_unavailable: true, scoring: { unavailable: true } };
    const face = payoutRowFace(row);
    assert.deepEqual(face, { actual: '—', final: '—', incentive: '—', note: 'Scorecard could not be read · payout on hold' });
    assert.equal(Object.values(face).some((text) => /₹|5,000|5000/.test(String(text))), false, 'no rupee figure anywhere on the face');
    assert.equal(PAYOUT_ON_HOLD_NOTE, face.note);
    /* Either flag alone is enough: the row flag or the scoring block. */
    assert.equal(payoutRowFace({ total: null, base_incentive: 1200, scoring: { unavailable: true } }).actual, '—');
    assert.equal(payoutRowFace({ total: null, base_incentive: 1200, scoring_unavailable: true }).note, PAYOUT_ON_HOLD_NOTE);
    assert.equal(scorecardUnreadable({ scoring: { unavailable: true } }), true);
});

test('a scored row keeps its columns: Actual is the pre-scoring ₹, Final and Incentive the scored payable', () => {
    assert.deepEqual(payoutRowFace({ total: 4500, base_incentive: 5000, payout_pct: 90, scoring: { payout_pct: 90, params: [] } }),
        { actual: '₹5,000', final: '₹4,500', incentive: '₹4,500', note: null });
    /* A real zero payout is ₹0, not missing. */
    assert.deepEqual(payoutRowFace({ total: 0, base_incentive: 0, scoring: { payout_pct: 0, params: [] } }),
        { actual: '₹0', final: '₹0', incentive: '₹0', note: null });
});

test('scoring switched off for the showroom, or a figure the engine did not send, is named - never ₹0', () => {
    assert.deepEqual(payoutRowFace({ total: 1200, base_incentive: 1200, scoring: { skipped: true } }),
        { actual: '₹1,200', final: '₹1,200', incentive: '₹1,200', note: null });
    assert.deepEqual(payoutRowFace({ total: null, base_incentive: null, scoring: { skipped: true } }),
        { actual: 'No data', final: 'Not scored', incentive: '—', note: null });
    assert.deepEqual(payoutRowFace({}), { actual: 'No data', final: 'No data', incentive: '—', note: null });
    assert.equal(payoutRs(''), '—');
    assert.equal(payoutRs(1234.56), '₹1,235');
});

test('owner 9-Oct-2026: Kitty on bill and a showroom-share slab are ordinary heads, so the row face is unchanged', () => {
    /* Kitty on bill is inside base_incentive before the scorecard scales it
       (₹3,700 Diamond + ₹175 on bills = ₹3,875 × 90%), so the face needs no
       new column or note; the opened row explains both heads. */
    const plain = { total: 3487.5, base_incentive: 3875, payout_pct: 90, scoring: { payout_pct: 90, params: [] } };
    const withHeads = { ...plain, heads: {
        diamond: { basis: 'showroom_share', share_pct: 10.4, share_actual: 1040000, share_total: 10000000, actual: 400000, total: 3700 },
        kitty_bill: { bills: 3, min_share_pct: 50, total: 175, list: [] },
    } };
    assert.deepEqual(payoutRowFace(withHeads), payoutRowFace(plain));
    assert.deepEqual(payoutRowFace(withHeads), { actual: '₹3,875', final: '₹3,488', incentive: '₹3,488', note: null });
    /* An unreadable scorecard still holds the whole row, the new heads included. */
    assert.deepEqual(payoutRowFace({ ...withHeads, total: null, scoring_unavailable: true }),
        { actual: '—', final: '—', incentive: '—', note: PAYOUT_ON_HOLD_NOTE });
});

/* ── The opened row: one line per head (owner 9-Oct-2026) ──────────────────
 * A month can now pick the Diamond / Antique slab by showroom share and pay a
 * flat "Kitty on bill" amount for each qualifying bill. Every other head -
 * own target, gates, Kitty windows, collection, the staff tabs, every snapshot
 * finalized earlier - must read exactly as it did; those lines are pinned here
 * as the page drew them before the change.
 *
 * The page is bundled in memory with the repo's esbuild (CSS as empty, React
 * bundled in) and its head lines are rendered on the server, like
 * shared-checkbox-disclosure.test.mjs: nothing is written to disk and no
 * browser or Vite server starts. HeadLine, PayRow, KittyBillLine and
 * PlanNotSavedNote are private to the page, so the probe is appended to the
 * page source in memory. */
const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pageDir = path.join(webRoot, 'src/pages/targets');
const { buildSync } = createRequire(import.meta.url)('esbuild');
const probe = `
import { createElement as probeElement } from 'react';
import { renderToStaticMarkup as probeMarkup } from 'react-dom/server';
export const renderHead = (props) => probeMarkup(probeElement(HeadLine, props));
export const renderRow = ({ staff = false, ...props }) => probeMarkup(probeElement(PayRow, { onToggle() {}, ...props, headDefs: staff ? HEAD_DEFS_STAFF : HEAD_DEFS_RSO }));
export const renderPlanNote = (planSource) => probeMarkup(probeElement(PlanNotSavedNote, { planSource }));
/* The bill list opens from a click, which a server render cannot make. The
   probe calls the head's own render (so its hooks run) and presses the
   disclosure once; the state change made during render is applied by the
   server's re-render. */
export const renderBillsOpened = (props) => {
    let pressed = false;
    const Probe = () => {
        const tree = KittyBillLine(props);
        if (!pressed) { pressed = true; tree.props.children.find((child) => child && child.type === DisclosureButton).props.onClick(); }
        return tree;
    };
    return probeMarkup(probeElement(Probe));
};
`;
const bundle = buildSync({
    stdin: { contents: `${fs.readFileSync(path.join(pageDir, 'RsoIncentivePayout.jsx'), 'utf8')}\n${probe}`, resolveDir: pageDir, loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    /* react-dom/server's CommonJS build requires Node built-ins at run time. */
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(webRoot, 'package.json')).href)});` },
    logLevel: 'silent',
});
const { renderHead, renderRow, renderBillsOpened, renderPlanNote } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

/* What a reader sees: the text of the markup, one space where a tag was. */
const textOf = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/\s+/g, ' ').trim();
const headNames = (html) => [...html.matchAll(/class="tva-mini__head-name">([^<]+)</g)].map((match) => match[1]);
/* The text of an opened bill list: the region its "Bill-wise list" button names. */
const billListText = (html) => {
    const region = /aria-expanded="true" aria-controls="([^"]+)"/.exec(html)?.[1];
    assert.ok(region && html.includes(`<div id="${region}" class="tva-mini__periods">`), html);
    return textOf(html.slice(html.indexOf(`<div id="${region}"`)));
};

/* An RSO who sold in two showrooms: the engine sends row.showrooms only then. */
const MOVER = [{ code: 'QA1', from: '2026-09-01', to: '2026-09-14' }, { code: 'QA2', from: '2026-09-15', to: '2026-09-30' }];
const OWN_TARGET = { target: 500000, actual: 400000, achievement_pct: 80, slab_rate: 0.5, slab_down: 0, gates: [], slab_pay: 2000, tag_bonus_pay: 0, special_sale: 0, special_pay: 0, total: 2000 };
const KITTY = { target: 300000, actual: 280000, net_value: 250000, achievement_pct: 93.3, slab_down: 1, gates: ['kitty_vs_store_kitty < 80%'], pay: 2500, negative_cut: 0, total: 2500 };
const COLLECTION = { target: 200000, actual: 190000, achievement_pct: 95, pay: 950, total: 950 };
/* The owner's worked example: showroom diamond ₹10,40,000 of ₹1,00,00,000 is 10.40%, slab 3 (0.80%) on the RSO's own ₹4,00,000. */
const SHARE = { basis: 'showroom_share', share_pct: 10.4, share_actual: 1040000, share_total: 10000000, actual: 400000,
    slab_no: 3, slab_rate: 0.8, slab_down: 0, gates: [], slab_pay: 3200, tag_bonus_pay: 500, special_sale: 0, special_pay: 0, total: 3700 };
/* Owner 9-Oct-2026: a bill's amount is shared equally between the RSOs who sold on it. Bill 1024 (Gold Plain, ₹25) was
   sold by two RSOs, so this RSO's part is ₹12.50 and the head comes to ₹162.50. `pay` is the RSO's rupees by rate class,
   `rate` the bill's full amount, `rsos` how many RSOs share it (sent only for two or more), `amount` the RSO's own part. */
const BILLS = {
    bills: 3, min_share_pct: 50, counts: { gold_plain: 1, antique: 1, diamond: 1 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    pay: { gold_plain: 12.5, antique: 50, diamond: 100 }, total: 162.5,
    list: [
        { invno: '1016', showroom: 'QA1', date: '2026-10-03', bill_value: 100000, kitty_amount: 61000, share_pct: 61, mix: 'gold_plain+diamond+antique', paid_as: 'antique', rate: 50, amount: 50 },
        { invno: '1017', showroom: 'QA1', date: '2026-10-04', bill_value: 80000, kitty_amount: 40000, share_pct: 50, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 },
        { invno: '1024', showroom: 'QA2', date: '2026-10-11', bill_value: 100000, kitty_amount: 50000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 },
    ],
};
const NO_BILLS = { bills: 0, min_share_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [] };
/* The head as it was built before the split (never released): the whole amount went to one RSO, so there was no `pay`,
   `rate` or `rsos`, and a bill sold by two people only said `shared`. */
const UNSPLIT_BILLS = {
    bills: 3, min_share_pct: 50, counts: { gold_plain: 1, antique: 1, diamond: 1 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 }, total: 175,
    list: [
        { invno: '1016', showroom: 'QA1', date: '2026-10-03', bill_value: 100000, kitty_amount: 61000, share_pct: 61, mix: 'gold_plain+diamond+antique', paid_as: 'antique', amount: 50 },
        { invno: '1017', showroom: 'QA1', date: '2026-10-04', bill_value: 80000, kitty_amount: 40000, share_pct: 50, mix: 'diamond', paid_as: 'diamond', amount: 100 },
        { invno: '1024', showroom: 'QA2', date: '2026-10-11', bill_value: 100000, kitty_amount: 50000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', amount: 25, shared: true },
    ],
};
/* Owner 10-Oct-2026: the month's rule says what the Kitty share is measured against, the bill's MRP with tax or its final
   sale price with tax. The engine names it on the head, right after min_share_pct, ONLY when it is MRP; every head above
   has no such key and is the released head. The same three bills on MRP: their bill_value and share_pct are then on MRP. */
const MRP_BILLS = { bills: 3, min_share_pct: 50, base: 'mrp_with_tax', counts: BILLS.counts, amounts: BILLS.amounts, pay: BILLS.pay, total: BILLS.total, list: BILLS.list };
/* The draw bill the owner sent on 10-Oct-2026, one Gold Plain piece: Draw discount ₹70,000, MRPWITHTAX 80,335.85,
   FINALSALEPRICEWITHTAX 10,336 (the report row). The bill number, showroom and day are made up. `rule` is what the head
   says of the month's rule ({} as released, or the base), `figures` the bill's value and Kitty share on that base. */
const drawBillHead = (rule, figures) => ({ bills: 1, min_share_pct: 50, ...rule, counts: { gold_plain: 1, antique: 0, diamond: 0 }, amounts: BILLS.amounts,
    pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
    list: [{ invno: '3001', showroom: 'QA1', date: '2026-10-08', kitty_amount: 70000, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25, ...figures }] });
/* Owner 10-Oct-2026, midday: which bill qualifies is redefined. On the new method a bill earns its amount when its INVOICE
   AMOUNT is at least the month's "Min bill ÷ SLS" times the SLS amount PAID on it, both read from the Payment-Wise
   Collection data. The engine names the method on the head (method 'sls_upsell', with min_multiple) and sends each bill's
   invoice amount (bill_value), sls_amount and multiple (cut to 2 decimals there); such a head has no min_share_pct and no
   base, and its bills no kitty_amount and no share_pct. Every Kitty on bill head above has no method: it is on the old
   method (Kitty discount as a share of the bill) and is the released head. The bills are the owner's own rows (showroom
   CHK, 2-Oct-2026), each one Gold Plain piece (₹25): RSO 177 sold 6851, 6887 and 6894. */
const upsellBill = (invno, billValue, slsAmount, multiple, rest = {}) => ({ invno, showroom: 'CHK', date: '2026-10-02', bill_value: billValue, sls_amount: slsAmount, multiple,
    mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25, ...rest });
const UPSELL_BILLS = { bills: 3, method: 'sls_upsell', min_multiple: 2, counts: { gold_plain: 3, antique: 0, diamond: 0 }, amounts: BILLS.amounts,
    pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75,
    list: [upsellBill('6851', 84930, 40000, 2.12), upsellBill('6887', 299681, 54000, 5.54), upsellBill('6894', 119284, 16000, 7.45)] };
const NO_UPSELL_BILLS = { bills: 0, method: 'sls_upsell', min_multiple: 2, counts: NO_BILLS.counts, amounts: BILLS.amounts, pay: NO_BILLS.pay, total: 0, list: [] };
/* A released head's own bills, classes and rupees as a month on the new method sends them: the method's name and the month's
   number on the head, and on each bill the SLS amount (here a quarter of the bill, so 4 times) where the Kitty amount and
   its % were. */
const asUpsell = ({ bills, min_share_pct: _share, base: _base, list, ...rest }) => ({ bills, method: 'sls_upsell', min_multiple: 2, ...rest,
    list: list.map(({ kitty_amount: _kitty, share_pct: _pct, ...bill }) => ({ ...bill, sls_amount: bill.bill_value / 4, multiple: 4 })) });
/* Owner 10-Oct-2026, afternoon: the rule in the owner's own formula, "(Invoice_Amt − SLS) ÷ Invoice_Amt ≥ 50%". A bill's
   upsell % is (invoice amount − SLS paid) ÷ invoice amount, and it earns its amount at the month's "Min upsell %" or more.
   The engine names the same method on the head and sends the month's number as min_upsell_pct (the owner's value: 50),
   and on each bill upsell_pct (cut to 2 decimals there, never rounded) where a bill had multiple; such a head has no
   min_multiple and its bills no multiple. A month saved by the midday release (UPSELL_BILLS above) is not moved: its head
   keeps min_multiple, and its words, until a Super admin saves the rule again. The bills are the owner's rows again: 6851 is
   an upsell of 52.9%, 6887 of 81.98% and 6894 of 86.58%. */
const upsellPctBill = (invno, billValue, slsAmount, upsellPct, rest = {}) => ({ invno, showroom: 'CHK', date: '2026-10-02', bill_value: billValue, sls_amount: slsAmount, upsell_pct: upsellPct,
    mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25, ...rest });
const UPSELL_PCT_BILLS = { bills: 3, method: 'sls_upsell', min_upsell_pct: 50, counts: { gold_plain: 3, antique: 0, diamond: 0 }, amounts: BILLS.amounts,
    pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75,
    list: [upsellPctBill('6851', 84930, 40000, 52.9), upsellPctBill('6887', 299681, 54000, 81.98), upsellPctBill('6894', 119284, 16000, 86.58)] };
const NO_UPSELL_PCT_BILLS = { bills: 0, method: 'sls_upsell', min_upsell_pct: 50, counts: NO_BILLS.counts, amounts: BILLS.amounts, pay: NO_BILLS.pay, total: 0, list: [] };
/* A released head's own bills, classes and rupees as a month saved by upsell % sends them: the method's name and the
   month's number on the head, and on each bill the SLS amount (a quarter of the bill, as in asUpsell: 4 times is an upsell
   of 75%) where the Kitty amount and its % were. */
const asUpsellPct = ({ bills, min_share_pct: _share, base: _base, list, ...rest }) => ({ bills, method: 'sls_upsell', min_upsell_pct: 50, ...rest,
    list: list.map(({ kitty_amount: _kitty, share_pct: _pct, ...bill }) => ({ ...bill, sls_amount: bill.bill_value / 4, upsell_pct: 75 })) });

test('heads the engine sent before October 2026 read exactly as they did: own target, gates, Kitty, collection, staff', () => {
    const lines = [
        ['diamond', 'Diamond', OWN_TARGET, undefined,
            'Diamond ₹2,000 target ₹5 L · achieved ₹4 L (80%) · slab ₹2,000 @0.5%'],
        ['diamond', 'Diamond', { ...OWN_TARGET, slab_down: 1, gates: ['store_total_sale < 80%'], tag_bonus_pay: 500, special_sale: 20000, special_pay: 300, total: 2800 }, MOVER,
            'Diamond −1 slab ₹2,800 target ₹5 L · achieved ₹4 L (80%) · slab ₹2,000 @0.5% · tag bonus +₹500 · special ₹300 ▼ Store sale (QA1 + QA2) was below 80% → slab down'],
        ['antique', 'Antique / PJWS', { ...OWN_TARGET, slab_up: 1, gates: ['store_category_sale ≥ 100% ↑1'], slab_rate: 0.625, slab_pay: 2500, total: 2500 }, undefined,
            'Antique / PJWS +1 slab ₹2,500 target ₹5 L · achieved ₹4 L (80%) · slab ₹2,500 @0.625% ▲ Store category sale crossed 100% → slab up'],
        ['diamond', 'Diamond', { ...OWN_TARGET, target: 0, target_blank: true, actual: 250000, achievement_pct: 0, slab_rate: 0, slab_pay: 0, total: 0 }, undefined,
            'Diamond ₹0 target ₹0 · counted as 0 (blank) · achieved ₹2.5 L (0%)'],
        ['diamond', 'Diamond', { target: 100000, actual: null, achievement_pct: null, total: 0 }, undefined,
            'Diamond ₹0 target ₹1 L · achieved not reported'],
        ['kitty', 'Kitty', KITTY, undefined,
            'Kitty −1 slab ₹2,500 target ₹3 L · achieved ₹2.8 L (93.3%) · net ₹2.5 L ← paid on this ▼ Showroom kitty was below 80% → slab down'],
        ['kitty', 'Kitty', { target: 300000, actual: 20000, net_value: -40000, achievement_pct: 6.7, slab_down: 0, gates: [], pay: 0, negative_cut: 4000, total: -4000 }, undefined,
            'Kitty ₹-4,000 target ₹3 L · achieved ₹20k (6.7%) · net ₹-40k ← paid on this · pay ₹0 − cut ₹4,000'],
        ['collection', 'Collection', COLLECTION, undefined,
            'Collection ₹950 target ₹2 L · achieved ₹1.9 L (95%)'],
        ['special_other', 'Special (other)', { special_pay: 300, total: 300 }, undefined,
            'Special (other) ₹300 · special ₹300'],
        /* The staff tabs: no target or actual on the head, and the gate note is the engine's own words. */
        ['diamond', 'Diamond', { achievement_pct: 9.6, slab_rate: 0.1, slab_pay: 1000, slab_down: 1, gates: ['store sale < 80%'], total: 1000 }, undefined,
            'Diamond −1 slab ₹1,000 · slab ₹1,000 @0.1% ▼ store sale < 80%'],
        ['sale', 'Sale', { achievement_pct: 61.5, slab_pay: 0, slab_down: 0, total: 0 }, undefined,
            'Sale ₹0'],
    ];
    for (const [headKey, label, h, showrooms, expected] of lines) {
        for (const rowOpen of [true, false]) assert.equal(textOf(renderHead({ headKey, label, h, showrooms, rowOpen })), expected);
    }
    /* Kitty in windows: each window keeps its own line (the month name is the browser's, "Sep" or "Sept"). */
    const windows = textOf(renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: {
        target: 300000, actual: 280000, net_value: 240000, achievement_pct: 93.3, slab_down: 0, gates: [], pay: 2600, negative_cut: 400, total: 2200, periods_count: 2,
        periods: [
            { no: 1, from: '2026-09-01', to: '2026-09-15', days: 15, target: 150000, actual: 320000, net_value: 280000, achievement_pct: 213.3, slab_rate: 1.5, pay: 2600, negative_cut: 0, total: 2600 },
            { no: 2, from: '2026-09-16', to: '2026-09-30', days: 15, target: 150000, actual: 0, net_value: -40000, achievement_pct: 0, slab_rate: null, pay: 0, negative_cut: 400, cut_rate: 1, cut_from_period: 1, total: -400 },
        ],
    } }));
    assert.match(windows, /^Kitty ₹2,200 target ₹3 L · achieved ₹2\.8 L \(93\.3%\) · net ₹2\.4 L ← paid on this · pay ₹2,600 − cut ₹400 P1 · 1–15 Sept? target ₹1\.5 L · achieved ₹3\.2 L \(213\.3%\) · net ₹2\.8 L → slab 1\.5% ₹2,600 P2 · 16–30 Sept? target ₹1\.5 L · achieved ₹0 \(0%\) · net ₹-40k · cut −₹400 @1% \(P1 slab\) ₹-400$/);
    /* The markup itself, not only its words. */
    assert.equal(renderHead({ headKey: 'diamond', label: 'Diamond', h: OWN_TARGET, rowOpen: true }),
        '<div class="tva-mini"><div class="tva-mini__top"><span class="tva-mini__label"><span class="tva-mini__head-name">Diamond</span></span>'
        + '<span class="tva-mini__amount ax-list-meta">₹2,000</span></div><div class="tva-mini__sub">target ₹5 L · achieved ₹4 L (80%) · slab ₹2,000 @0.5%</div></div>');
    /* A head a row does not carry draws nothing: an older snapshot has no Kitty on bill. */
    assert.equal(renderHead({ headKey: 'kitty_bill', label: 'Kitty on bill', h: undefined, rowOpen: true }), '');
    assert.equal(renderHead({ headKey: 'diamond', label: 'Diamond', h: null, rowOpen: true }), '');
});

test('owner 9-Oct-2026: a head on showroom share reads from the share; its slab shift and gate note stay', () => {
    const plain = textOf(renderHead({ headKey: 'diamond', label: 'Diamond', h: SHARE, rowOpen: true }));
    assert.equal(plain, 'Diamond ₹3,700 showroom share 10.4% (Diamond ₹10,40,000 of total sale ₹1,00,00,000) · own sale ₹4,00,000 · slab ₹3,200 @0.8% · tag bonus +₹500');
    /* The RSO's own target plays no part, so none is shown, and the bare "value" line of a target-less head is not used either. */
    assert.doesNotMatch(plain, /target|achieved|value/);
    /* Store sale under 80%: one slab down, said the same way as on every other head; the pooled showrooms are named on both lines. */
    assert.equal(textOf(renderHead({ headKey: 'diamond', label: 'Diamond', showrooms: MOVER, rowOpen: true,
        h: { ...SHARE, slab_no: 2, slab_rate: 0.4, slab_down: 1, gates: ['store_total_sale < 80%'], slab_pay: 1600, total: 2100 } })),
    'Diamond −1 slab ₹2,100 showroom share (QA1 + QA2) 10.4% (Diamond ₹10,40,000 of total sale ₹1,00,00,000) · own sale ₹4,00,000 · slab ₹1,600 @0.4% · tag bonus +₹500 ▼ Store sale (QA1 + QA2) was below 80% → slab down');
    /* No showroom sale: the share has its own wording, never 0%. The slab was picked with 0, so the first slab still pays. */
    const unknown = textOf(renderHead({ headKey: 'antique', label: 'Antique / PJWS', rowOpen: true,
        h: { ...SHARE, share_pct: null, share_actual: 0, share_total: 0, slab_no: 1, slab_rate: 0.1, slab_pay: 400, tag_bonus_pay: 0, total: 400 } }));
    assert.equal(unknown, 'Antique / PJWS ₹400 showroom share not available (no showroom sale) · own sale ₹4,00,000 · slab ₹400 @0.1%');
    assert.doesNotMatch(unknown, /0%|₹0(?![\d,.])/);
});

test('owner 9-Oct-2026: Kitty on bill says what earned, and lists the bills only when asked', () => {
    const closed = renderHead({ headKey: 'kitty_bill', label: 'Kitty on bill', h: BILLS, rowOpen: true });
    /* What the RSO earned in each rate class, never count × rate, and to the paisa: the head's amount is the sum of the parts. */
    assert.equal(textOf(closed), 'Kitty on bill ₹162.50 3 bills with Kitty at 50% or more of the bill · Diamond 1 bill ₹100 · Antique 1 bill ₹50 · Gold Plain 1 bill ₹12.50 Bill-wise list');
    assert.ok(closed.includes('<span class="tva-mini__amount ax-list-meta">₹162.50</span>'), closed);
    assert.doesNotMatch(closed, /×/);
    /* A class, its bills and its amount stay on one line (no-break spaces); the line breaks only at a " · ". */
    const held = (text) => text.replaceAll(' ', String.fromCharCode(160));
    assert.ok(closed.includes(`<div class="tva-mini__sub">3 bills with Kitty at 50% or more of the bill · ${held('Diamond 1 bill ₹100')} · ${held('Antique 1 bill ₹50')} · ${held('Gold Plain 1 bill ₹12.50')}</div>`), closed);
    /* A real button that says it is closed, and names no region while there is none. */
    assert.match(closed, /<button type="button" class="app-disclosure tva-mini__prow" aria-expanded="false"><span class="tva-mini__pmid">Bill-wise list<\/span>/);
    assert.doesNotMatch(closed, /aria-controls|tva-mini__periods|Bill 1016/);
    /* While its payout row is closed the row's region is only clipped, so the button leaves the Tab order. */
    assert.match(renderHead({ headKey: 'kitty_bill', label: 'Kitty on bill', h: BILLS, rowOpen: false }), /<button tabindex="-1" type="button" class="app-disclosure tva-mini__prow" aria-expanded="false">/);
    /* The rule is on and nothing qualified: a real ₹0, said in words, with nothing to open. */
    const none = renderHead({ headKey: 'kitty_bill', label: 'Kitty on bill', h: NO_BILLS, rowOpen: true });
    assert.equal(textOf(none), 'Kitty on bill ₹0 no qualifying bill');
    assert.doesNotMatch(none, /<button/);

    /* Opened: the region the button names is the list, in the periods block's rows. */
    const opened = renderBillsOpened({ label: 'Kitty on bill', rowOpen: true, h: { ...BILLS, bills: 112, list_more: 109 } });
    const region = /<button type="button" class="app-disclosure tva-mini__prow" aria-expanded="true" aria-controls="([^"]+)">/.exec(opened)?.[1];
    assert.ok(region, opened);
    assert.ok(opened.includes(`<div id="${region}" class="tva-mini__periods">`), 'aria-controls resolves to the list');
    assert.equal(opened.match(/<div class="tva-mini__prow">/g).length, 3, 'one row per listed bill');
    assert.equal(textOf(opened.slice(opened.indexOf(`<div id="${region}"`))),
        'Bill 1016 · QA1 · 3 Oct bill ₹1,00,000 · Kitty ₹61,000 (61%) · Gold Plain + Diamond + Antique → Antique ₹50 '
        + 'Bill 1017 · QA1 · 4 Oct bill ₹80,000 · Kitty ₹40,000 (50%) · Diamond → Diamond ₹100 '
        + 'Bill 1024 · QA2 · 11 Oct bill ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs ₹12.50 '
        + '+ 109 more bills');
    assert.match(opened, /<div class="tva-mini__note">\+ 109 more bills<\/div>/);
    /* Each bill is its name over its detail, with the amount beside them. */
    assert.ok(opened.includes('<div class="tva-mini__prow"><span class="tva-mini__pmid"><span class="tva-mini__pwin" style="display:block">Bill 1016 · QA1 · 3 Oct</span> '
        + 'bill ₹1,00,000 · Kitty ₹61,000 (61%) · Gold Plain + Diamond + Antique → Antique</span><span class="ax-list-meta">₹50</span></div>'));
    /* A bill sold by two RSOs says its full amount and the split in its detail; the amount beside it is this RSO's own part. */
    assert.ok(opened.includes('<div class="tva-mini__prow"><span class="tva-mini__pmid"><span class="tva-mini__pwin" style="display:block">Bill 1024 · QA2 · 11 Oct</span> '
        + 'bill ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs</span><span class="ax-list-meta">₹12.50</span></div>'));
});

test('owner 9-Oct-2026: a bill split between three RSOs shows 8.33, and a head from before the split shows no made-up figure', () => {
    /* ₹25 between three RSOs: ₹8.33 each (the bill pays ₹24.99 in all). The paise are on the head, in its line and on the bill. */
    const third = { ...NO_BILLS, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 8.33, antique: 0, diamond: 0 }, total: 8.33,
        list: [{ ...BILLS.list[2], rsos: 3, amount: 8.33 }] };
    assert.equal(textOf(renderHead({ headKey: 'kitty_bill', label: 'Kitty on bill', h: third, rowOpen: true })),
        'Kitty on bill ₹8.33 1 bill with Kitty at 50% or more of the bill · Gold Plain 1 bill ₹8.33 Bill-wise list');
    const thirdOpened = renderBillsOpened({ label: 'Kitty on bill', rowOpen: true, h: third });
    assert.equal(billListText(thirdOpened),
        'Bill 1024 · QA2 · 11 Oct bill ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 3 RSOs ₹8.33');
    assert.doesNotMatch(textOf(thirdOpened), /₹8(?!\.33)|more bill/, 'a part of ₹8.33 is never shown as ₹8');

    /* Built before the split and never released: no `pay`, and `shared` where `rsos` now is. The card still draws; each
       class says its amount was not reported, and a bill shows the amount as it was saved with no word about a split. */
    const before = renderHead({ headKey: 'kitty_bill', label: 'Kitty on bill', h: UNSPLIT_BILLS, rowOpen: true });
    assert.equal(textOf(before), 'Kitty on bill ₹175 3 bills with Kitty at 50% or more of the bill · Diamond 1 bill amount not reported · Antique 1 bill amount not reported '
        + '· Gold Plain 1 bill amount not reported Bill-wise list');
    const beforeOpened = renderBillsOpened({ label: 'Kitty on bill', rowOpen: true, h: UNSPLIT_BILLS });
    assert.equal(billListText(beforeOpened),
        'Bill 1016 · QA1 · 3 Oct bill ₹1,00,000 · Kitty ₹61,000 (61%) · Gold Plain + Diamond + Antique → Antique ₹50 '
        + 'Bill 1017 · QA1 · 4 Oct bill ₹80,000 · Kitty ₹40,000 (50%) · Diamond → Diamond ₹100 '
        + 'Bill 1024 · QA2 · 11 Oct bill ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain ₹25');
    assert.doesNotMatch(`${textOf(before)} ${textOf(beforeOpened)}`, /split|another RSO|×|NaN|undefined|₹0(?![\d,.])/);
});

test('owner 10-Oct-2026: a Kitty on bill head on MRP reads "of the MRP" and names each bill\'s MRP; the card is otherwise the released card', () => {
    const card = (h) => renderHead({ headKey: 'kitty_bill', label: 'Kitty on bill', h, rowOpen: true });
    const cardOpened = (h) => renderBillsOpened({ label: 'Kitty on bill', rowOpen: true, h });
    const released = card(BILLS);
    const closed = card(MRP_BILLS);
    assert.equal(textOf(closed), 'Kitty on bill ₹162.50 3 bills with Kitty at 50% or more of the MRP · Diamond 1 bill ₹100 · Antique 1 bill ₹50 · Gold Plain 1 bill ₹12.50 Bill-wise list');
    /* The same markup and classes: those words of the summary line are the whole difference, and a class, its bills and
       its amount are still held on one line by no-break spaces. */
    assert.notEqual(closed, released);
    assert.equal(closed, released.replace('or more of the bill · ', 'or more of the MRP · '));
    const held = (text) => text.replaceAll(' ', String.fromCharCode(160));
    assert.ok(closed.includes(`<div class="tva-mini__sub">3 bills with Kitty at 50% or more of the MRP · ${held('Diamond 1 bill ₹100')} · ${held('Antique 1 bill ₹50')} · ${held('Gold Plain 1 bill ₹12.50')}</div>`), closed);

    /* Opened: each bill names the value its % is of. "MRP" in place of "bill" is the whole difference there too, on a
       bill sold by one RSO and on a bill split between two. */
    const releasedOpened = cardOpened(BILLS);
    const opened = cardOpened(MRP_BILLS);
    assert.equal(billListText(opened),
        'Bill 1016 · QA1 · 3 Oct MRP ₹1,00,000 · Kitty ₹61,000 (61%) · Gold Plain + Diamond + Antique → Antique ₹50 '
        + 'Bill 1017 · QA1 · 4 Oct MRP ₹80,000 · Kitty ₹40,000 (50%) · Diamond → Diamond ₹100 '
        + 'Bill 1024 · QA2 · 11 Oct MRP ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs ₹12.50');
    assert.ok(opened.includes('<div class="tva-mini__prow"><span class="tva-mini__pmid"><span class="tva-mini__pwin" style="display:block">Bill 1016 · QA1 · 3 Oct</span> '
        + 'MRP ₹1,00,000 · Kitty ₹61,000 (61%) · Gold Plain + Diamond + Antique → Antique</span><span class="ax-list-meta">₹50</span></div>'));
    assert.ok(opened.includes('<div class="tva-mini__prow"><span class="tva-mini__pmid"><span class="tva-mini__pwin" style="display:block">Bill 1024 · QA2 · 11 Oct</span> '
        + 'MRP ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs</span><span class="ax-list-meta">₹12.50</span></div>'));
    assert.equal(releasedOpened.match(/<\/span> bill ₹/g).length, 3);
    assert.equal(opened, releasedOpened.replace('or more of the bill · ', 'or more of the MRP · ').replaceAll('</span> bill ₹', '</span> MRP ₹'));

    /* The owner's draw bill: ₹70,000 of Draw discount on an MRP of ₹80,335.85. On MRP the card says 87.13% beside the MRP. */
    const drawOnMrp = drawBillHead({ base: 'mrp_with_tax' }, { bill_value: 80335.85, share_pct: 87.13 });
    assert.equal(textOf(card(drawOnMrp)), 'Kitty on bill ₹25 1 bill with Kitty at 50% or more of the MRP · Gold Plain 1 bill ₹25 Bill-wise list');
    assert.equal(billListText(cardOpened(drawOnMrp)), 'Bill 3001 · QA1 · 8 Oct MRP ₹80,336 · Kitty ₹70,000 (87.13%) · Gold Plain → Gold Plain ₹25');
    /* The same bill in a month still on the final sale price: the released head and the released words, 677.24% beside
       the ₹10,336 that was left after the discount. */
    const drawOnFinalPrice = drawBillHead({}, { bill_value: 10336, share_pct: 677.24 });
    assert.equal(textOf(card(drawOnFinalPrice)), 'Kitty on bill ₹25 1 bill with Kitty at 50% or more of the bill · Gold Plain 1 bill ₹25 Bill-wise list');
    assert.equal(billListText(cardOpened(drawOnFinalPrice)), 'Bill 3001 · QA1 · 8 Oct bill ₹10,336 · Kitty ₹70,000 (677.24%) · Gold Plain → Gold Plain ₹25');
    /* Sold by two RSOs, on MRP: ₹12.50 each, said as before. */
    const drawShared = { ...drawBillHead({ base: 'mrp_with_tax' }, { bill_value: 80335.85, share_pct: 87.13, rsos: 2, amount: 12.5 }), pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5 };
    assert.equal(textOf(card(drawShared)), 'Kitty on bill ₹12.50 1 bill with Kitty at 50% or more of the MRP · Gold Plain 1 bill ₹12.50 Bill-wise list');
    assert.equal(billListText(cardOpened(drawShared)), 'Bill 3001 · QA1 · 8 Oct MRP ₹80,336 · Kitty ₹70,000 (87.13%) · Gold Plain → Gold Plain · ₹25 split between 2 RSOs ₹12.50');
    /* A bill whose value was not sent says so in words beside "MRP": never ₹0. */
    const thin = cardOpened(drawBillHead({ base: 'mrp_with_tax' }, { bill_value: undefined, share_pct: undefined }));
    assert.equal(billListText(thin), 'Bill 3001 · QA1 · 8 Oct MRP not reported · Kitty ₹70,000 · Gold Plain → Gold Plain ₹25');
    assert.doesNotMatch(billListText(thin), /₹0(?![\d,.])|NaN|undefined/);

    /* The rule on MRP and nothing qualified: the same real ₹0 in the same words. No share is named, so no base is either. */
    assert.equal(card({ ...NO_BILLS, base: 'mrp_with_tax' }), card(NO_BILLS));
    assert.equal(textOf(card({ ...NO_BILLS, base: 'mrp_with_tax' })), 'Kitty on bill ₹0 no qualifying bill');
    /* A base this page does not know (the engine sends the key only for MRP) draws the released card: its words name
       no price, so they are never false. */
    for (const base of ['final_price_with_tax', 'MRP_WITH_TAX', 'mrp', '', null, 1, true, ['mrp_with_tax']]) {
        assert.equal(card({ ...BILLS, base }), released, `closed, base ${JSON.stringify(base)}`);
        assert.equal(cardOpened({ ...BILLS, base }), releasedOpened, `opened, base ${JSON.stringify(base)}`);
    }
    assert.doesNotMatch(`${released} ${releasedOpened}`, /MRP/);
});

test('owner 10-Oct-2026, midday: a Kitty on bill head on the new method reads "N times the SLS amount" and names each bill\'s invoice amount and SLS amount; the card is otherwise the released card', () => {
    const card = (h) => renderHead({ headKey: 'kitty_bill', label: 'Kitty on bill', h, rowOpen: true });
    const cardOpened = (h) => renderBillsOpened({ label: 'Kitty on bill', rowOpen: true, h });
    const held = (text) => text.replaceAll(' ', String.fromCharCode(160));

    /* Several bills: RSO 177's three, ₹25 each. */
    const closed = card(UPSELL_BILLS);
    assert.equal(textOf(closed), 'Kitty on bill ₹75 3 bills at 2 times the SLS amount or more · Gold Plain 3 bills ₹75 Bill-wise list');
    assert.ok(closed.includes('<span class="tva-mini__amount ax-list-meta">₹75</span>'), closed);
    /* A class, its bills and its amount stay on one line (no-break spaces); the words that say what qualified wrap like any others. */
    assert.ok(closed.includes(`<div class="tva-mini__sub">3 bills at 2 times the SLS amount or more · ${held('Gold Plain 3 bills ₹75')}</div>`), closed);
    /* One bill: the owner's RSOs 164, 175 and 158 have one each. */
    const one = { ...UPSELL_BILLS, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25, list: [UPSELL_BILLS.list[0]] };
    assert.equal(textOf(card(one)), 'Kitty on bill ₹25 1 bill at 2 times the SLS amount or more · Gold Plain 1 bill ₹25 Bill-wise list');
    /* The month's own number: a rule saved at 3 times. */
    assert.equal(textOf(card({ ...one, min_multiple: 3 })), 'Kitty on bill ₹25 1 bill at 3 times the SLS amount or more · Gold Plain 1 bill ₹25 Bill-wise list');

    /* Opened: each bill names its invoice amount, the SLS amount paid on it and how many times the one is of the other.
       The owner's row 6851: Invoice_Amt 84,930, SLS 40,000, 2.12 times, one Gold Plain piece, ₹25. */
    const opened = cardOpened(UPSELL_BILLS);
    assert.equal(opened.match(/<div class="tva-mini__prow">/g).length, 3, 'one row per listed bill');
    assert.equal(billListText(opened),
        'Bill 6851 · CHK · 2 Oct bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain ₹25 '
        + 'Bill 6887 · CHK · 2 Oct bill ₹2,99,681 · SLS ₹54,000 (5.54 times) · Gold Plain → Gold Plain ₹25 '
        + 'Bill 6894 · CHK · 2 Oct bill ₹1,19,284 · SLS ₹16,000 (7.45 times) · Gold Plain → Gold Plain ₹25');
    assert.ok(opened.includes('<div class="tva-mini__prow"><span class="tva-mini__pmid"><span class="tva-mini__pwin" style="display:block">Bill 6851 · CHK · 2 Oct</span> '
        + 'bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain</span><span class="ax-list-meta">₹25</span></div>'));
    /* Sold by two RSOs: ₹12.50 each, the split worded as on every head; the amount beside it is this RSO's own part. */
    const shared = { ...one, pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5, list: [{ ...UPSELL_BILLS.list[0], rsos: 2, amount: 12.5 }] };
    assert.equal(textOf(card(shared)), 'Kitty on bill ₹12.50 1 bill at 2 times the SLS amount or more · Gold Plain 1 bill ₹12.50 Bill-wise list');
    const sharedOpened = cardOpened(shared);
    assert.equal(billListText(sharedOpened), 'Bill 6851 · CHK · 2 Oct bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain · ₹25 split between 2 RSOs ₹12.50');
    assert.ok(sharedOpened.includes('<div class="tva-mini__prow"><span class="tva-mini__pmid"><span class="tva-mini__pwin" style="display:block">Bill 6851 · CHK · 2 Oct</span> '
        + 'bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain · ₹25 split between 2 RSOs</span><span class="ax-list-meta">₹12.50</span></div>'));
    /* The rate class comes from the bill's sale lines (the bill numbers here are made up): a Gold Plain and a Diamond
       line take the owner's table (Gold Plain, ₹25), and a Diamond-only bill is ₹100. */
    const classes = { ...UPSELL_BILLS, bills: 2, counts: { gold_plain: 1, antique: 0, diamond: 1 }, pay: { gold_plain: 25, antique: 0, diamond: 100 }, total: 125,
        list: [upsellBill('7001', 385451, 32000, 12.04, { mix: 'gold_plain+diamond' }), upsellBill('7002', 100000, 50000, 2, { mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 })] };
    assert.equal(textOf(card(classes)), 'Kitty on bill ₹125 2 bills at 2 times the SLS amount or more · Diamond 1 bill ₹100 · Gold Plain 1 bill ₹25 Bill-wise list');
    /* Exactly double is "2 times": how many times is printed as the engine sent it. */
    assert.equal(billListText(cardOpened(classes)),
        'Bill 7001 · CHK · 2 Oct bill ₹3,85,451 · SLS ₹32,000 (12.04 times) · Gold Plain + Diamond → Gold Plain ₹25 '
        + 'Bill 7002 · CHK · 2 Oct bill ₹1,00,000 · SLS ₹50,000 (2 times) · Diamond → Diamond ₹100');
    /* A figure that was not sent is a word beside its name: never ₹0. */
    const thin = billListText(cardOpened({ ...one, list: [{ ...UPSELL_BILLS.list[0], bill_value: undefined, sls_amount: undefined, multiple: undefined }] }));
    assert.equal(thin, 'Bill 6851 · CHK · 2 Oct bill not reported · SLS not reported · Gold Plain → Gold Plain ₹25');
    assert.doesNotMatch(thin, /₹0(?![\d,.])|NaN|undefined/);

    /* The rule is on and nothing qualified (the owner's RSOs 194 and 159): the same real ₹0, in the same words and the
       same markup as on a head of the old method, with nothing to open. */
    const none = card(NO_UPSELL_BILLS);
    assert.equal(textOf(none), 'Kitty on bill ₹0 no qualifying bill');
    assert.doesNotMatch(none, /<button/);
    assert.equal(none, card(NO_BILLS));

    /* The card itself is the released card. With a released head's own bills, classes and rupees on the new method,
       the words that say what qualified are the whole difference: closed, the lead of the summary line; opened, that
       and each bill's "SLS ₹… (… times)" where "Kitty ₹… (…%)" was. */
    const released = card(BILLS);
    const releasedOpened = cardOpened(BILLS);
    const sameRupees = asUpsell(BILLS);
    assert.equal(card(sameRupees), released.replace('with Kitty at 50% or more of the bill · ', 'at 2 times the SLS amount or more · '));
    assert.notEqual(card(sameRupees), released);
    assert.equal(cardOpened(sameRupees), releasedOpened.replace('with Kitty at 50% or more of the bill · ', 'at 2 times the SLS amount or more · ')
        .replace(' · Kitty ₹61,000 (61%)', ' · SLS ₹25,000 (4 times)').replace(' · Kitty ₹40,000 (50%)', ' · SLS ₹20,000 (4 times)').replace(' · Kitty ₹50,000 (50%)', ' · SLS ₹25,000 (4 times)'));
    assert.equal(billListText(cardOpened(sameRupees)),
        'Bill 1016 · QA1 · 3 Oct bill ₹1,00,000 · SLS ₹25,000 (4 times) · Gold Plain + Diamond + Antique → Antique ₹50 '
        + 'Bill 1017 · QA1 · 4 Oct bill ₹80,000 · SLS ₹20,000 (4 times) · Diamond → Diamond ₹100 '
        + 'Bill 1024 · QA2 · 11 Oct bill ₹1,00,000 · SLS ₹25,000 (4 times) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs ₹12.50');
    /* Nothing of the old method is said on a card of the new one: no Kitty share, no % and no price. */
    for (const drawn of [closed, opened, sharedOpened, card(sameRupees), cardOpened(sameRupees)]) assert.doesNotMatch(textOf(drawn), /with Kitty|Kitty ₹|%|MRP|of the bill/);
    /* And nothing of the new method on a released card, on either base. */
    assert.doesNotMatch(`${textOf(released)} ${textOf(releasedOpened)} ${textOf(card(MRP_BILLS))} ${textOf(cardOpened(MRP_BILLS))}`, /SLS ₹|SLS amount|times/);

    /* Only the exact name is the new method. A head that carries the old method's own figure (min_share_pct) draws
       the released card whatever an unknown `method` says, on either base. */
    for (const method of ['next_rule', 'SLS_UPSELL', ' sls_upsell', '', null, 1, true, ['sls_upsell']]) {
        assert.equal(card({ ...BILLS, method }), released, `closed, method ${JSON.stringify(method)}`);
        assert.equal(cardOpened({ ...BILLS, method }), releasedOpened, `opened, method ${JSON.stringify(method)}`);
        assert.equal(card({ ...MRP_BILLS, method }), card(MRP_BILLS), `closed on MRP, method ${JSON.stringify(method)}`);
        assert.equal(cardOpened({ ...MRP_BILLS, method }), cardOpened(MRP_BILLS), `opened on MRP, method ${JSON.stringify(method)}`);
        /* Without that figure the method is one this page cannot word. The card says so and still shows what the
           engine sent (the bills, each class's rupees, each bill's value, its rate class and its part): it makes no
           sentence about Kitty, a share or the SLS amount, and no ₹0. */
        const unknown = { ...UPSELL_BILLS, method };
        assert.equal(textOf(card(unknown)), 'Kitty on bill ₹75 3 bills, rule not reported · Gold Plain 3 bills ₹75 Bill-wise list', `method ${JSON.stringify(method)}`);
        assert.equal(billListText(cardOpened(unknown)),
            'Bill 6851 · CHK · 2 Oct bill ₹84,930 · rule figures not reported · Gold Plain → Gold Plain ₹25 '
            + 'Bill 6887 · CHK · 2 Oct bill ₹2,99,681 · rule figures not reported · Gold Plain → Gold Plain ₹25 '
            + 'Bill 6894 · CHK · 2 Oct bill ₹1,19,284 · rule figures not reported · Gold Plain → Gold Plain ₹25', `method ${JSON.stringify(method)}`);
        assert.doesNotMatch(`${textOf(card(unknown))} ${billListText(cardOpened(unknown))}`, /with Kitty|Kitty ₹|Kitty not|SLS|times|%|MRP|₹0(?![\d,.])|NaN|undefined/);
    }
});

test('owner 10-Oct-2026, afternoon: a Kitty on bill head by upsell % reads "an upsell of N% or more" and names each bill\'s invoice amount, SLS amount and upsell %; the card is otherwise the released card', () => {
    const card = (h) => renderHead({ headKey: 'kitty_bill', label: 'Kitty on bill', h, rowOpen: true });
    const cardOpened = (h) => renderBillsOpened({ label: 'Kitty on bill', rowOpen: true, h });
    const held = (text) => text.replaceAll(' ', String.fromCharCode(160));

    /* Several bills: RSO 177's three, ₹25 each. */
    const closed = card(UPSELL_PCT_BILLS);
    assert.equal(textOf(closed), 'Kitty on bill ₹75 3 bills with an upsell of 50% or more · Gold Plain 3 bills ₹75 Bill-wise list');
    assert.ok(closed.includes('<span class="tva-mini__amount ax-list-meta">₹75</span>'), closed);
    /* A class, its bills and its amount stay on one line (no-break spaces); the words that say what qualified wrap like any others. */
    assert.ok(closed.includes(`<div class="tva-mini__sub">3 bills with an upsell of 50% or more · ${held('Gold Plain 3 bills ₹75')}</div>`), closed);
    /* One bill: the owner's RSOs 164, 175 and 158 have one each. */
    const one = { ...UPSELL_PCT_BILLS, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25, list: [UPSELL_PCT_BILLS.list[0]] };
    assert.equal(textOf(card(one)), 'Kitty on bill ₹25 1 bill with an upsell of 50% or more · Gold Plain 1 bill ₹25 Bill-wise list');
    /* The month's own number, as the engine sent it: a rule saved at 60%, and one saved at 33.33%. */
    assert.equal(textOf(card({ ...one, min_upsell_pct: 60 })), 'Kitty on bill ₹25 1 bill with an upsell of 60% or more · Gold Plain 1 bill ₹25 Bill-wise list');
    assert.equal(textOf(card({ ...one, min_upsell_pct: 33.33 })), 'Kitty on bill ₹25 1 bill with an upsell of 33.33% or more · Gold Plain 1 bill ₹25 Bill-wise list');
    /* A head by upsell % whose number was not sent says so in words: never a number made up on the page. */
    const noNumber = textOf(card({ ...one, min_upsell_pct: null }));
    assert.equal(noNumber, 'Kitty on bill ₹25 1 bill with an upsell of the set upsell % or more · Gold Plain 1 bill ₹25 Bill-wise list');
    assert.doesNotMatch(noNumber, /\d%|times/);

    /* Opened: each bill names its invoice amount, the SLS amount paid on it and its upsell %. The owner's row 6851:
       Invoice_Amt 84,930, SLS 40,000, an upsell of 44,930, so 52.9%; one Gold Plain piece, ₹25. */
    const opened = cardOpened(UPSELL_PCT_BILLS);
    assert.equal(opened.match(/<div class="tva-mini__prow">/g).length, 3, 'one row per listed bill');
    assert.equal(billListText(opened),
        'Bill 6851 · CHK · 2 Oct bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain ₹25 '
        + 'Bill 6887 · CHK · 2 Oct bill ₹2,99,681 · SLS ₹54,000 (upsell 81.98%) · Gold Plain → Gold Plain ₹25 '
        + 'Bill 6894 · CHK · 2 Oct bill ₹1,19,284 · SLS ₹16,000 (upsell 86.58%) · Gold Plain → Gold Plain ₹25');
    assert.ok(opened.includes('<div class="tva-mini__prow"><span class="tva-mini__pmid"><span class="tva-mini__pwin" style="display:block">Bill 6851 · CHK · 2 Oct</span> '
        + 'bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain</span><span class="ax-list-meta">₹25</span></div>'));
    /* Sold by two RSOs: ₹12.50 each, the split worded as on every head; the amount beside it is this RSO's own part. */
    const shared = { ...one, pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5, list: [{ ...UPSELL_PCT_BILLS.list[0], rsos: 2, amount: 12.5 }] };
    assert.equal(textOf(card(shared)), 'Kitty on bill ₹12.50 1 bill with an upsell of 50% or more · Gold Plain 1 bill ₹12.50 Bill-wise list');
    const sharedOpened = cardOpened(shared);
    assert.equal(billListText(sharedOpened), 'Bill 6851 · CHK · 2 Oct bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain · ₹25 split between 2 RSOs ₹12.50');
    assert.ok(sharedOpened.includes('<div class="tva-mini__prow"><span class="tva-mini__pmid"><span class="tva-mini__pwin" style="display:block">Bill 6851 · CHK · 2 Oct</span> '
        + 'bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain · ₹25 split between 2 RSOs</span><span class="ax-list-meta">₹12.50</span></div>'));
    /* The rate class comes from the bill's sale lines (the bill numbers here are made up): a Gold Plain and a Diamond
       line take the owner's table (Gold Plain, ₹25), and a Diamond-only bill is ₹100. */
    const classes = { ...UPSELL_PCT_BILLS, bills: 2, counts: { gold_plain: 1, antique: 0, diamond: 1 }, pay: { gold_plain: 25, antique: 0, diamond: 100 }, total: 125,
        list: [upsellPctBill('7001', 385451, 32000, 91.69, { mix: 'gold_plain+diamond' }), upsellPctBill('7002', 100000, 50000, 50, { mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 })] };
    assert.equal(textOf(card(classes)), 'Kitty on bill ₹125 2 bills with an upsell of 50% or more · Diamond 1 bill ₹100 · Gold Plain 1 bill ₹25 Bill-wise list');
    /* Exactly half is "50%": the % is printed as the engine sent it, never rounded here. */
    assert.equal(billListText(cardOpened(classes)),
        'Bill 7001 · CHK · 2 Oct bill ₹3,85,451 · SLS ₹32,000 (upsell 91.69%) · Gold Plain + Diamond → Gold Plain ₹25 '
        + 'Bill 7002 · CHK · 2 Oct bill ₹1,00,000 · SLS ₹50,000 (upsell 50%) · Diamond → Diamond ₹100');
    /* A % that was not sent is left out with its parenthesis, never worked out here; an amount that was not sent is a
       word beside its name: never ₹0. */
    assert.equal(billListText(cardOpened({ ...one, list: [{ ...UPSELL_PCT_BILLS.list[0], upsell_pct: undefined }] })),
        'Bill 6851 · CHK · 2 Oct bill ₹84,930 · SLS ₹40,000 · Gold Plain → Gold Plain ₹25');
    const thin = billListText(cardOpened({ ...one, list: [{ ...UPSELL_PCT_BILLS.list[0], bill_value: undefined, sls_amount: undefined, upsell_pct: undefined }] }));
    assert.equal(thin, 'Bill 6851 · CHK · 2 Oct bill not reported · SLS not reported · Gold Plain → Gold Plain ₹25');
    assert.doesNotMatch(thin, /₹0(?![\d,.])|NaN|undefined|%/);
    /* Owner: "chk me bhi bill number 6085 hoga to dlk me bhi". 6085 of CHK and 6085 of DLK are two bills, each with its
       own amounts. An RSO who sold on both (the figures are made up) has two rows, each named by number and showroom. */
    const twinsOpened = cardOpened({ ...UPSELL_PCT_BILLS, bills: 2, counts: { gold_plain: 2, antique: 0, diamond: 0 }, pay: { gold_plain: 50, antique: 0, diamond: 0 }, total: 50,
        list: [upsellPctBill('6085', 100000, 40000, 60), upsellPctBill('6085', 90000, 40000, 55.55, { showroom: 'DLK' })] });
    assert.equal(twinsOpened.match(/<div class="tva-mini__prow">/g).length, 2, 'one row per bill, not per bill number');
    assert.equal(billListText(twinsOpened),
        'Bill 6085 · CHK · 2 Oct bill ₹1,00,000 · SLS ₹40,000 (upsell 60%) · Gold Plain → Gold Plain ₹25 '
        + 'Bill 6085 · DLK · 2 Oct bill ₹90,000 · SLS ₹40,000 (upsell 55.55%) · Gold Plain → Gold Plain ₹25');

    /* The rule is on and nothing qualified (the owner's RSOs 194 and 159): the same real ₹0, in the same words and the
       same markup as on every Kitty on bill head, with nothing to open. */
    const none = card(NO_UPSELL_PCT_BILLS);
    assert.equal(textOf(none), 'Kitty on bill ₹0 no qualifying bill');
    assert.doesNotMatch(none, /<button/);
    assert.equal(none, card(NO_UPSELL_BILLS));
    assert.equal(none, card(NO_BILLS));

    /* The card itself is the released card. With a released head's own bills, classes and rupees by upsell %, the words
       that say what qualified are the whole difference: closed, the lead of the summary line; opened, that and each
       bill's "SLS ₹… (upsell …%)" where "Kitty ₹… (…%)" was. */
    const released = card(BILLS);
    const releasedOpened = cardOpened(BILLS);
    const sameRupees = asUpsellPct(BILLS);
    assert.equal(card(sameRupees), released.replace('with Kitty at 50% or more of the bill · ', 'with an upsell of 50% or more · '));
    assert.notEqual(card(sameRupees), released);
    assert.equal(cardOpened(sameRupees), releasedOpened.replace('with Kitty at 50% or more of the bill · ', 'with an upsell of 50% or more · ')
        .replace(' · Kitty ₹61,000 (61%)', ' · SLS ₹25,000 (upsell 75%)').replace(' · Kitty ₹40,000 (50%)', ' · SLS ₹20,000 (upsell 75%)').replace(' · Kitty ₹50,000 (50%)', ' · SLS ₹25,000 (upsell 75%)'));
    assert.equal(billListText(cardOpened(sameRupees)),
        'Bill 1016 · QA1 · 3 Oct bill ₹1,00,000 · SLS ₹25,000 (upsell 75%) · Gold Plain + Diamond + Antique → Antique ₹50 '
        + 'Bill 1017 · QA1 · 4 Oct bill ₹80,000 · SLS ₹20,000 (upsell 75%) · Diamond → Diamond ₹100 '
        + 'Bill 1024 · QA2 · 11 Oct bill ₹1,00,000 · SLS ₹25,000 (upsell 75%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs ₹12.50');
    /* It is also the card of the same month saved as a number of times (a quarter of the bill is 4 times, and an upsell
       of 75%), but for the lead and each bill's parenthesis. */
    const sameTimes = asUpsell(BILLS);
    assert.equal(card(sameRupees), card(sameTimes).replace('at 2 times the SLS amount or more · ', 'with an upsell of 50% or more · '));
    assert.equal(cardOpened(sameTimes).split(' (4 times) · ').length, 4, 'three bills, each with its number of times');
    assert.equal(cardOpened(sameRupees), cardOpened(sameTimes).replace('at 2 times the SLS amount or more · ', 'with an upsell of 50% or more · ').replaceAll(' (4 times) · ', ' (upsell 75%) · '));
    /* Nothing of the other forms is said on a card by upsell %: no number of times, no Kitty share and no price. */
    for (const drawn of [closed, opened, sharedOpened, twinsOpened, card(sameRupees), cardOpened(sameRupees)]) assert.doesNotMatch(textOf(drawn), /with Kitty|Kitty ₹|times|MRP|of the bill/);
    /* And nothing of an upsell % on the card of a month saved as a number of times, or on a released card on either base. */
    assert.doesNotMatch([card(UPSELL_BILLS), cardOpened(UPSELL_BILLS), card(sameTimes), cardOpened(sameTimes), released, releasedOpened, card(MRP_BILLS), cardOpened(MRP_BILLS)].map(textOf).join(' '), /upsell/);

    /* Only the method's exact name WITH min_upsell_pct is this form. A head saved as a number of times draws the card
       the midday release draws, also when the key is there but holds undefined ("not sent") and when its bills carry a
       % as well. */
    assert.equal(card({ ...UPSELL_BILLS, min_upsell_pct: undefined }), card(UPSELL_BILLS));
    assert.equal(cardOpened({ ...UPSELL_BILLS, min_upsell_pct: undefined, list: UPSELL_BILLS.list.map((bill) => ({ ...bill, upsell_pct: 52.9 })) }), cardOpened(UPSELL_BILLS));
    /* The key decides, as it does for the engine: beside a min_multiple, and with bills that carry a number of times too. */
    assert.equal(card({ ...UPSELL_PCT_BILLS, min_multiple: 2 }), closed);
    assert.equal(cardOpened({ ...UPSELL_PCT_BILLS, min_multiple: 2, list: UPSELL_PCT_BILLS.list.map((bill) => ({ ...bill, multiple: 2.12 })) }), opened);
    /* A head with no method is a released head on the old method, on either base, whatever else it holds. */
    assert.equal(card({ ...BILLS, min_upsell_pct: 50 }), released);
    assert.equal(cardOpened({ ...BILLS, min_upsell_pct: 50 }), releasedOpened);
    assert.equal(card({ ...MRP_BILLS, min_upsell_pct: 50 }), card(MRP_BILLS));
    assert.equal(cardOpened({ ...MRP_BILLS, min_upsell_pct: 50 }), cardOpened(MRP_BILLS));
    for (const method of ['next_rule', 'SLS_UPSELL', ' sls_upsell', '', null, 1, true, ['sls_upsell']]) {
        assert.equal(card({ ...BILLS, method, min_upsell_pct: 50 }), released, `closed, method ${JSON.stringify(method)}`);
        assert.equal(cardOpened({ ...BILLS, method, min_upsell_pct: 50 }), releasedOpened, `opened, method ${JSON.stringify(method)}`);
        /* A method this page does not know is not made the upsell method by min_upsell_pct: the card says the rule was
           not reported, as it did, and makes no sentence about an upsell, the SLS amount or Kitty, and no ₹0. */
        const unknown = { ...UPSELL_PCT_BILLS, method };
        assert.equal(textOf(card(unknown)), 'Kitty on bill ₹75 3 bills, rule not reported · Gold Plain 3 bills ₹75 Bill-wise list', `method ${JSON.stringify(method)}`);
        assert.equal(billListText(cardOpened(unknown)),
            'Bill 6851 · CHK · 2 Oct bill ₹84,930 · rule figures not reported · Gold Plain → Gold Plain ₹25 '
            + 'Bill 6887 · CHK · 2 Oct bill ₹2,99,681 · rule figures not reported · Gold Plain → Gold Plain ₹25 '
            + 'Bill 6894 · CHK · 2 Oct bill ₹1,19,284 · rule figures not reported · Gold Plain → Gold Plain ₹25', `method ${JSON.stringify(method)}`);
        assert.doesNotMatch(`${textOf(card(unknown))} ${billListText(cardOpened(unknown))}`, /upsell|with Kitty|Kitty ₹|Kitty not|SLS|times|%|MRP|₹0(?![\d,.])|NaN|undefined/);
    }
});

test('owner 9-Oct-2026: a month whose plan is not saved carries one notice, worded for last month\'s plan and for the template', () => {
    const lastMonth = renderPlanNote('last_month');
    /* The page's own warning note (the class its other month-level notices use), announced politely. */
    assert.match(lastMonth, /^<div class="tgx-feedback tgx-feedback--warning" role="status"><p>[^<]+<\/p><\/div>$/);
    assert.equal(textOf(lastMonth), "This month's incentive plan is not saved yet. It is worked out on last month's plan until it is saved on Set RSO Incentive.");
    assert.equal(textOf(renderPlanNote('default')), "This month's incentive plan is not saved yet. It is worked out on the built-in template until it is saved on Set RSO Incentive.");
    /* A saved month, and a finalized snapshot, carry no plan_source: nothing is drawn. */
    for (const saved of [undefined, null, '', 'saved']) assert.equal(renderPlanNote(saved), '');
    /* The notice is words only: no rupee on the page comes from it. */
    assert.doesNotMatch(`${textOf(lastMonth)} ${textOf(renderPlanNote('default'))}`, /₹|\d/);
});

test('owner 9-Oct-2026: an opened row lists Kitty on bill after Kitty; a row or a tab without it shows no such card', () => {
    const face = { rso_key: 'E:QA-1', emp_code: 'QA-1', name: 'Synthetic One', branch_id: 1, branch_code: 'QA1', total: 6850, base_incentive: 6850 };
    const october = renderRow({ open: true, row: { ...face, heads: { diamond: SHARE, kitty: KITTY, kitty_bill: BILLS, collection: COLLECTION } } });
    assert.deepEqual(headNames(october), ['Diamond', 'Kitty', 'Kitty on bill', 'Collection']);
    /* An older month, or a snapshot finalized earlier: the same row without the head has no card and no bill button. */
    const older = renderRow({ open: true, row: { ...face, heads: { diamond: OWN_TARGET, kitty: KITTY, collection: COLLECTION } } });
    assert.deepEqual(headNames(older), ['Diamond', 'Kitty', 'Collection']);
    assert.doesNotMatch(older, /Kitty on bill|Bill-wise list|showroom share/);
    /* The staff tabs have their own head list: a Kitty on bill head is never drawn there. */
    const staff = renderRow({ staff: true, open: true, row: { ...face, heads: { sale: { achievement_pct: 104.2, slab_rate: null, slab_pay: 5000, slab_down: 0, gates: [], total: 5000 }, kitty_bill: BILLS } } });
    assert.deepEqual(headNames(staff), ['Sale']);

    /* An RSO who sold in two showrooms: the note names the showroom share among the pooled checks only when a head uses it. */
    const moverNote = (heads) => textOf(renderRow({ open: true, row: { ...face, showrooms: MOVER, heads } }));
    assert.match(moverNote({ diamond: SHARE }), /the showroom checks \(store sale, showroom share, showroom Kitty, manual scores\) use these showrooms together\./);
    assert.match(moverNote({ diamond: OWN_TARGET }), /the showroom checks \(store sale, showroom Kitty, manual scores\) use these showrooms together\./);
});

/* ── Owner 16-Oct-2026: a negative Kitty cycle carries to the next ─────────
 * The owner's Table 2 ("only RSO"): salary 20,000, Kitty target 1,20,000, 3
 * cycles of 40,000. The windows as the engine sends them on a month whose
 * Negative cut basis is carry_next_period: today's figures plus carry_in,
 * premature and final_value; slab_rate null where the Final Value is
 * negative. The slab is picked by New Value ÷ target (25% and 30% → 3%). */
const carryWindow = (no, from, to, figures) => ({ no, from: `2026-10-${from}`, to: `2026-10-${to}`, days: Number(to) - Number(from) + 1, target: 40000, negative_cut: 0, ...figures });
const TABLE_2 = [
    carryWindow(1, '01', '10', { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, total: 0, carry_in: 0, premature: 12000, final_value: -2000 }),
    carryWindow(2, '11', '20', { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, total: 0, carry_in: -2000, premature: 16000, final_value: -6000 }),
    carryWindow(3, '21', '31', { actual: 10000, net_value: 10000, achievement_pct: 25, slab_rate: 3, pay: 120, total: 120, carry_in: -6000, premature: 0, final_value: 4000 }),
];
const CARRY_KITTY = { target: 120000, actual: 32000, net_value: 4000, achievement_pct: 26.7, slab_down: 0, gates: [], pay: 120, negative_cut: 0, total: 120,
    periods_count: 3, periods: TABLE_2, negative_basis: 'carry_next_period', carry_dropped: 0 };

test('owner 16-Oct-2026: each cycle of a carry month reads in the owner\'s column words, in full rupees, and says where a negative went', () => {
    const line = (window, next) => payoutCarryWindowText(window, next, payoutRs);
    assert.deepEqual(TABLE_2.map((window, index) => line(window, TABLE_2[index + 1]?.no ?? null)), [
        'target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature ₹0 · PreMature ₹12,000 · Final Value −₹2,000 → carried to P2',
        'target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 · PreMature ₹16,000 · Final Value −₹6,000 → carried to P3',
        'target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature −₹6,000 · PreMature ₹0 · Final Value ₹4,000 → slab 3%',
    ]);
    /* A negative left after the last cycle with NO cut on the window (a snapshot finalized before the last-cycle cut,
       or a Deduct % of 0) is not carried anywhere, and says so as it did. */
    const short = carryWindow(3, '21', '31', { actual: 3000, net_value: 3000, achievement_pct: 7.5, slab_rate: null, pay: 0, total: 0, carry_in: -5000, premature: 0, final_value: -2000 });
    assert.equal(line(short, null), 'target ₹40,000 · New Value ₹3,000 (7.5%) · Old Cycle Premature −₹5,000 · PreMature ₹0 · Final Value −₹2,000 → not carried (month ends)');
    assert.equal(line({ ...short, cut_rate: 0 }, null), line(short, null), 'a Deduct % of 0 cuts nothing and reads as no cut');
    /* Owner 16-Oct-2026, 09:05 ("last wale me to cut krna he hame"): the LAST cycle's negative Final Value, the carried
       negative included, is cut at the Deduct %. Their example: −2,000 and −4,000 carried in as −6,000, the cycle's own
       ₹2,000 − ₹5,000 = −3,000, Final Value −9,000 → cut 10% = −₹900, and the cycle's amount is −₹900. */
    const lastCut = carryWindow(3, '21', '31', { actual: 2000, net_value: -3000, achievement_pct: 5, slab_rate: null, pay: 0, negative_cut: 900, cut_rate: 10, total: -900, carry_in: -6000, premature: 5000, final_value: -9000 });
    assert.equal(line(lastCut, null), 'target ₹40,000 · New Value ₹2,000 (5%) · Old Cycle Premature −₹6,000 · PreMature ₹5,000 · Final Value −₹9,000 → cut −₹900 @10% (last cycle)');
    assert.equal(payoutCarryAmount(lastCut, payoutRs), '−₹900');
    /* The rate is printed as the engine sent it; a cut without its rate still names the cut, never a made-up %. */
    assert.equal(line({ ...lastCut, negative_cut: 225, cut_rate: 2.5, total: -225 }, null).split(' · ').pop(), 'Final Value −₹9,000 → cut −₹225 @2.5% (last cycle)');
    assert.equal(line({ ...lastCut, cut_rate: undefined }, null).split(' · ').pop(), 'Final Value −₹9,000 → cut −₹900 (last cycle)');
    /* Kept groups on the page: the cut stays whole with its rate and "(last cycle)", the words are the same. */
    assert.equal(payoutCarryWindowText(lastCut, null, payoutRs, { keepGroups: true }).replace(/\s+/g, ' '), line(lastCut, null));
    assert.match(payoutCarryWindowText(lastCut, null, payoutRs, { keepGroups: true }), new RegExp(`→${String.fromCharCode(160)}cut${String.fromCharCode(160)}−₹900${String.fromCharCode(160)}@10%${String.fromCharCode(160)}\\(last${String.fromCharCode(160)}cycle\\)$`));
    /* Every other cycle's amount reads exactly as the page's format prints it; one not sent is "—". */
    for (const window of TABLE_2) assert.equal(payoutCarryAmount(window, payoutRs), payoutRs(window.total));
    assert.equal(payoutCarryAmount({ ...short, total: null }, payoutRs), '—');
    assert.equal(payoutCarryAmount({ ...short, total: -0.4 }, payoutRs), '₹0');
    /* A Final Value of exactly 0 pays ₹0 at its slab and carries nothing. */
    const even = carryWindow(2, '11', '20', { actual: 20000, net_value: 5000, achievement_pct: 50, slab_rate: 3, pay: 0, total: 0, carry_in: -5000, premature: 15000, final_value: 0 });
    assert.equal(line(even, 3), 'target ₹40,000 · New Value ₹20,000 (50%) · Old Cycle Premature −₹5,000 · PreMature ₹15,000 · Final Value ₹0 → slab 3%');
    /* No cut is named on any of them: there is none. A −0 is ₹0, and a figure the engine did not send is a word, never ₹0. */
    for (const text of [...TABLE_2.map((window) => line(window, 9)), line(short, null), line(even, 3)]) assert.doesNotMatch(text, /cut|₹-|−₹0\b/i);
    assert.equal(line({ no: 1, target: null, actual: undefined, achievement_pct: null, slab_rate: null, carry_in: -0, premature: '', final_value: null }, 2),
        'target not set · New Value not reported · Old Cycle Premature ₹0 · PreMature not reported · Final Value not reported → carried to P2');
    /* Paise in the net: the minus goes with the whole-rupee figure shown. −0.40 reads ₹0 (still carried: the engine
       sent no slab), and −0.50 rounds to −₹1 with its sign. */
    const paise = carryWindow(1, '01', '10', { actual: 10000, net_value: -0.4, achievement_pct: 25, slab_rate: null, pay: 0, total: 0, carry_in: 0, premature: 10000.4, final_value: -0.4 });
    assert.equal(line(paise, 2), 'target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature ₹0 · PreMature ₹10,000 · Final Value ₹0 → carried to P2');
    assert.equal(line({ ...paise, no: 2, net_value: 5000.4, slab_rate: 3, carry_in: -0.4, final_value: 5000 }, 3),
        'target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature ₹0 · PreMature ₹10,000 · Final Value ₹5,000 → slab 3%');
    assert.equal(line({ ...paise, carry_in: -0.6, final_value: -0.5 }, 2),
        'target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature −₹1 · PreMature ₹10,000 · Final Value −₹1 → carried to P2');
    /* On the page each column word stays with its figure (no-break spaces inside a group): a phone breaks the line
       only at a " · " or before the arrow. The words are the same. */
    const kept = payoutCarryWindowText(TABLE_2[1], 3, payoutRs, { keepGroups: true });
    assert.deepEqual(kept.split(' · '), ['target ₹40,000', 'New Value ₹12,000 (30%)', 'Old Cycle Premature −₹2,000', 'PreMature ₹16,000', 'Final Value −₹6,000 → carried to P3']
        .map((part) => part.replace(/ (?!→)/g, String.fromCharCode(160))));
    assert.equal(kept.replace(/\s+/g, ' '), line(TABLE_2[1], 3));
    assert.match(renderHead({ headKey: 'kitty', label: 'Kitty', h: CARRY_KITTY, rowOpen: true }), /<div class="tva-mini__prow tva-mini__prow--carry"><span class="tva-mini__pwin">P2 · 11–20 Oct<\/span>/);
    assert.equal(payoutKittyCarries(CARRY_KITTY), true);
    for (const head of [KITTY, { ...KITTY, negative_basis: 'fixed_pct' }, { ...KITTY, negative_basis: 'prev_period_slab' }, null, undefined]) assert.equal(payoutKittyCarries(head), false);
});

test('owner 16-Oct-2026: a carry month\'s Kitty card names a cut only where the last cycle was cut; its head line is not "paid on" the month net; every other month reads as before', () => {
    const text = textOf(renderHead({ headKey: 'kitty', label: 'Kitty', h: CARRY_KITTY, rowOpen: true }));
    assert.equal(text, 'Kitty ₹120 target ₹1.2 L · achieved ₹32k (26.7%) · net ₹4k'
        + ' P1 · 1–10 Oct target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature ₹0 · PreMature ₹12,000 · Final Value −₹2,000 → carried to P2 ₹0'
        + ' P2 · 11–20 Oct target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 · PreMature ₹16,000 · Final Value −₹6,000 → carried to P3 ₹0'
        + ' P3 · 21–31 Oct target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature −₹6,000 · PreMature ₹0 · Final Value ₹4,000 → slab 3% ₹120');
    assert.doesNotMatch(text, /cut|paid on this/);
    /* A last cycle left negative with no cut on it (a snapshot finalized before the last-cycle cut, or a Deduct % of
       0): its line says so, its amount is ₹0, and the card names no cut, exactly as before. */
    const lastShort = textOf(renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: { ...CARRY_KITTY, pay: 0, total: 0, carry_dropped: -2000, periods: [
        TABLE_2[0], TABLE_2[1], { ...TABLE_2[2], actual: 4000, net_value: 4000, achievement_pct: 10, slab_rate: null, pay: 0, total: 0, final_value: -2000 }] } }));
    assert.match(lastShort, / P3 · 21–31 Oct target ₹40,000 · New Value ₹4,000 \(10%\) · Old Cycle Premature −₹6,000 · PreMature ₹0 · Final Value −₹2,000 → not carried \(month ends\) ₹0$/);
    assert.doesNotMatch(lastShort, /cut/);
    /* Owner 16-Oct-2026, 09:05, their example: the last cycle's Final Value −9,000 is cut 10% = −₹900. The window
       reads its cut and −₹900 at the right; the head names the cut as every other head does, pay ₹0 − cut ₹900, and
       its amount is written as its cycles' amounts are: −₹900 over the cut cycle's −₹900, never ₹-900 over −₹900
       (review 16-Oct-2026). The cycles before it are not cut. */
    const OWNER_CUT = { target: 120000, actual: 24000, net_value: -9000, achievement_pct: 20, slab_down: 0, gates: [], pay: 0, negative_cut: 900, total: -900,
        periods_count: 3, negative_basis: 'carry_next_period', carry_dropped: -9000, periods: [TABLE_2[0], TABLE_2[1],
            { ...TABLE_2[2], actual: 2000, net_value: -3000, achievement_pct: 5, slab_rate: null, pay: 0, negative_cut: 900, cut_rate: 10, total: -900, carry_in: -6000, premature: 5000, final_value: -9000 }] };
    const ownerCutHtml = renderHead({ headKey: 'kitty', label: 'Kitty', h: OWNER_CUT, rowOpen: true });
    const ownerCut = textOf(ownerCutHtml);
    /* The head's amount and the cut cycle's amount are one and the same text, in the place each always had. */
    assert.match(ownerCutHtml, /<span class="tva-mini__amount ax-list-meta">−₹900<\/span>/);
    assert.match(ownerCutHtml, /\(last\scycle\)<\/span><span class="ax-list-meta">−₹900<\/span><\/div>/);
    assert.doesNotMatch(ownerCutHtml, /₹-900/);
    /* Not sent is "—", as any head's; a negative under half a rupee (paise) reads ₹0, as a cycle's does. */
    assert.match(renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: { ...OWNER_CUT, total: undefined } }), /<span class="tva-mini__amount ax-list-meta">—<\/span>/);
    assert.match(renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: { ...OWNER_CUT, total: -0.4 } }), /<span class="tva-mini__amount ax-list-meta">₹0<\/span>/);
    assert.equal(ownerCut, 'Kitty −₹900 target ₹1.2 L · achieved ₹24k (20%) · net ₹-9k · pay ₹0 − cut ₹900'
        + ' P1 · 1–10 Oct target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature ₹0 · PreMature ₹12,000 · Final Value −₹2,000 → carried to P2 ₹0'
        + ' P2 · 11–20 Oct target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 · PreMature ₹16,000 · Final Value −₹6,000 → carried to P3 ₹0'
        + ' P3 · 21–31 Oct target ₹40,000 · New Value ₹2,000 (5%) · Old Cycle Premature −₹6,000 · PreMature ₹5,000 · Final Value −₹9,000 → cut −₹900 @10% (last cycle) −₹900');
    assert.doesNotMatch(ownerCut, /paid on this|month ends/);
    /* P1 +10,000 paid at 3% (₹300), P2 −5,000 carried, P3's own +3,000 → Final Value −2,000 → cut ₹200: the head is
       pay ₹300 − cut ₹200 = ₹100. */
    const mixed = textOf(renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: { ...OWNER_CUT, actual: 13000, net_value: 8000, achievement_pct: 10.8, pay: 300, negative_cut: 200, total: 100, carry_dropped: -2000, periods: [
        { ...TABLE_2[0], actual: 10000, net_value: 10000, slab_rate: 3, pay: 300, total: 300, premature: 0, final_value: 10000 },
        { ...TABLE_2[1], actual: 0, net_value: -5000, achievement_pct: 0, carry_in: 0, premature: 5000, final_value: -5000 },
        { ...TABLE_2[2], actual: 3000, net_value: 3000, achievement_pct: 7.5, slab_rate: null, pay: 0, negative_cut: 200, cut_rate: 10, total: -200, carry_in: -5000, premature: 0, final_value: -2000 }] } }));
    assert.match(mixed, /^Kitty ₹100 .* · pay ₹300 − cut ₹200 P1 /);
    assert.match(mixed, / Final Value ₹10,000 → slab 3% ₹300 P2 /);
    assert.match(mixed, / Final Value −₹5,000 → carried to P3 ₹0 P3 /);
    assert.match(mixed, / Final Value −₹2,000 → cut −₹200 @10% \(last cycle\) −₹200$/);
    /* One cycle (or the monthly fallback while period data syncs): the month is the last cycle, so a negative month
       is cut at the Deduct %, and the head names it as a Fixed % head does. With no cut on it (a snapshot finalized
       before, or a Deduct % of 0) it pays ₹0 and names no cut, exactly as before. */
    const oneCycle = { target: 120000, actual: 10000, net_value: -2000, achievement_pct: 8.3, slab_down: 0, gates: [], pay: 0, negative_cut: 0, total: 0, negative_basis: 'carry_next_period' };
    assert.equal(textOf(renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: oneCycle })), 'Kitty ₹0 target ₹1.2 L · achieved ₹10k (8.3%) · net ₹-2k ← paid on this');
    const oneCut = renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: { ...oneCycle, negative_cut: 200, total: -200 } });
    assert.equal(textOf(oneCut), 'Kitty ₹-200 target ₹1.2 L · achieved ₹10k (8.3%) · net ₹-2k ← paid on this · pay ₹0 − cut ₹200');
    const { negative_basis: _oneBasis, ...oneFixed } = { ...oneCycle, negative_cut: 200, total: -200 };
    assert.equal(oneCut, renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: oneFixed }), 'a one-cycle carry cut reads as a Fixed % cut, tag for tag');

    /* The owner's Table 1, as paid today (fixed 10%): the same card, word for word and tag for tag, with the key or without it. */
    const TABLE_1 = { target: 120000, actual: 32000, net_value: 4000, achievement_pct: 26.7, slab_down: 0, gates: [], pay: 300, negative_cut: 600, total: -300, periods_count: 3, periods: [
        { ...TABLE_2[0], slab_rate: null, negative_cut: 200, cut_rate: 10, total: -200 },
        { ...TABLE_2[1], net_value: -4000, slab_rate: null, negative_cut: 400, cut_rate: 10, total: -400 },
        { ...TABLE_2[2], slab_rate: 3, pay: 300, total: 300 },
    ].map(({ carry_in: _in, premature: _pre, final_value: _final, ...window }) => window) };
    const today = renderHead({ headKey: 'kitty', label: 'Kitty', h: TABLE_1, rowOpen: true });
    assert.equal(textOf(today), 'Kitty ₹-300 target ₹1.2 L · achieved ₹32k (26.7%) · net ₹4k ← paid on this · pay ₹300 − cut ₹600'
        + ' P1 · 1–10 Oct target ₹40k · achieved ₹10k (25%) · net ₹-2k · cut −₹200 @10% ₹-200'
        + ' P2 · 11–20 Oct target ₹40k · achieved ₹12k (30%) · net ₹-4k · cut −₹400 @10% ₹-400'
        + ' P3 · 21–31 Oct target ₹40k · achieved ₹10k (25%) → slab 3% ₹300');
    for (const negative_basis of ['fixed_pct', 'prev_period_slab']) {
        assert.equal(renderHead({ headKey: 'kitty', label: 'Kitty', h: { ...TABLE_1, negative_basis }, rowOpen: true }), today, negative_basis);
    }
    /* A snapshot from before the key that happens to hold the carry figures is still read the old way. */
    const { negative_basis: _basis, carry_dropped: _dropped, ...stored } = CARRY_KITTY;
    assert.doesNotMatch(textOf(renderHead({ headKey: 'kitty', label: 'Kitty', h: stored, rowOpen: true })), /New Value|Old Cycle Premature|Final Value/);
});

/* Owner 16-Oct-2026, 09:45: "ek baat or jab tak cyce start na ho tab tak prematur value us cycle me mt dikana na he uski
   clauclation . esa na ho ki cyclce 11-20 me -1000 h wo cycle me 21 se 31 me bhi dikha di or value bhi - me ho rhe ho".
   The engine sends a cycle whose first day (IST) is still ahead as not_started: true, with nothing worked out for it. */
const AHEAD = (no, from, to, figures = {}) => carryWindow(no, from, to, { not_started: true, actual: 0, net_value: 0, achievement_pct: 0, slab_rate: null, pay: 0, negative_cut: 0, total: 0,
    carry_in: 0, premature: 0, final_value: null, ...figures });

test('owner 16-Oct-2026, 09:45: a carry cycle that has not started shows only its target and its first day, never a carried negative or a cut', () => {
    const line = (window, next) => payoutCarryWindowText(window, next, payoutRs);
    const p3 = AHEAD(3, '21', '31');
    assert.equal(line(p3, null), 'target ₹40,000 · starts 21 Oct');
    assert.equal(payoutCarryAmount(p3, payoutRs), '—');
    /* Whatever figures the window holds, nothing of them is shown before the day: not a sale entered early, not the
       −1,000 of the cycle before, not a cut. */
    const early = { ...p3, actual: 5000, net_value: -1000, achievement_pct: 12.5, premature: 6000, carry_in: -1000, final_value: -2000, negative_cut: 200, cut_rate: 10, total: -200 };
    assert.equal(line(early, null), 'target ₹40,000 · starts 21 Oct');
    assert.equal(payoutCarryAmount(early, payoutRs), '—');
    /* On the page the groups stay whole, the words the same. */
    const nbsp = String.fromCharCode(160);
    assert.equal(payoutCarryWindowText(p3, null, payoutRs, { keepGroups: true }), `target${nbsp}₹40,000 · starts${nbsp}21${nbsp}Oct`);
    /* The month name is the app's own ("Sep", never "Sept"); a start not sent is said in words; a target not set as everywhere. */
    assert.equal(line({ ...p3, from: '2026-09-21', to: '2026-09-30' }, null), 'target ₹40,000 · starts 21 Sep');
    assert.equal(line({ ...p3, from: '2026-10-01' }, 2), 'target ₹40,000 · starts 1 Oct');
    assert.equal(line({ ...p3, from: undefined }, null), 'target ₹40,000 · not started yet');
    assert.equal(line({ ...p3, target: null }, null), 'target not set · starts 21 Oct');
    /* A window without the key, or with it false, is a started cycle and reads exactly as now. */
    for (const window of TABLE_2) {
        assert.equal(line({ ...window, not_started: false }, 9), line(window, 9));
        assert.equal(payoutCarryAmount({ ...window, not_started: false }, payoutRs), payoutCarryAmount(window, payoutRs));
    }
});

test('owner 16-Oct-2026, 09:45: on 16 Oct a mid-month RSO\'s P2 −1,000 says it is carried to P3, and P3 (21–31) shows no −₹1,000 and no cut until it starts', () => {
    /* P1 New Value 12,000 − PreMature 2,000 = 10,000 → slab 3% = ₹300; P2 5,000 − 6,000 = −1,000 → ₹0, carried to P3;
       P3 has not started. The head counts the started cycles only: pay ₹300, no cut, ₹300. */
    const MID = { target: 120000, actual: 17000, net_value: 9000, achievement_pct: 14.2, slab_down: 0, gates: [], pay: 300, negative_cut: 0, total: 300, periods_count: 3,
        negative_basis: 'carry_next_period', carry_dropped: 0, periods: [
            carryWindow(1, '01', '10', { actual: 12000, net_value: 10000, achievement_pct: 30, slab_rate: 3, pay: 300, total: 300, carry_in: 0, premature: 2000, final_value: 10000 }),
            carryWindow(2, '11', '20', { actual: 5000, net_value: -1000, achievement_pct: 12.5, slab_rate: null, pay: 0, total: 0, carry_in: 0, premature: 6000, final_value: -1000 }),
            AHEAD(3, '21', '31')] };
    const html = renderHead({ headKey: 'kitty', label: 'Kitty', h: MID, rowOpen: true });
    const text = textOf(html);
    assert.equal(text, 'Kitty ₹300 target ₹1.2 L · achieved ₹17k (14.2%) · net ₹9k'
        + ' P1 · 1–10 Oct target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature ₹0 · PreMature ₹2,000 · Final Value ₹10,000 → slab 3% ₹300'
        + ' P2 · 11–20 Oct target ₹40,000 · New Value ₹5,000 (12.5%) · Old Cycle Premature ₹0 · PreMature ₹6,000 · Final Value −₹1,000 → carried to P3 ₹0'
        + ' P3 · 21–31 Oct target ₹40,000 · starts 21 Oct —');
    const p3 = text.slice(text.indexOf(' P3 · '));
    assert.doesNotMatch(p3, /−₹1,000|₹-|cut|New Value|Old Cycle Premature|PreMature|Final Value|month ends/);
    assert.doesNotMatch(text, /\bcut\b|paid on this/);
    /* The row is a carry row like the others, its amount in the same place. */
    assert.match(html, /<div class="tva-mini__prow tva-mini__prow--carry"><span class="tva-mini__pwin">P3 · 21–31 Oct<\/span><span class="tva-mini__pmid">target\s₹40,000 · starts\s21\sOct<\/span><span class="ax-list-meta">—<\/span><\/div>/);
    /* On 21 Oct the engine starts P3 at once: the carried −1,000 is its Old Cycle Premature and, as the last cycle,
       its negative Final Value is cut (10% → −₹100); the head then names the cut. */
    const started = { ...MID, pay: 300, negative_cut: 100, total: 200, carry_dropped: -1000, periods: [MID.periods[0], MID.periods[1],
        carryWindow(3, '21', '31', { actual: 0, net_value: 0, achievement_pct: 0, slab_rate: null, pay: 0, negative_cut: 100, cut_rate: 10, total: -100, carry_in: -1000, premature: 0, final_value: -1000 })] };
    const startedText = textOf(renderHead({ headKey: 'kitty', label: 'Kitty', h: started, rowOpen: true }));
    assert.match(startedText, /^Kitty ₹200 .* · pay ₹300 − cut ₹100 P1 /);
    assert.match(startedText, / P3 · 21–31 Oct target ₹40,000 · New Value ₹0 \(0%\) · Old Cycle Premature −₹1,000 · PreMature ₹0 · Final Value −₹1,000 → cut −₹100 @10% \(last cycle\) −₹100$/);
    /* A month not begun (or the 1st–10th of one still ahead): every cycle names its first day, the head pays ₹0. */
    const ahead = textOf(renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: { ...MID, actual: 0, net_value: 0, achievement_pct: 0, pay: 0, total: 0,
        periods: [AHEAD(1, '01', '10'), AHEAD(2, '11', '20'), AHEAD(3, '21', '31')] } }));
    assert.equal(ahead, 'Kitty ₹0 target ₹1.2 L · achieved ₹0 (0%)'
        + ' P1 · 1–10 Oct target ₹40,000 · starts 1 Oct — P2 · 11–20 Oct target ₹40,000 · starts 11 Oct — P3 · 21–31 Oct target ₹40,000 · starts 21 Oct —');
    /* A Fixed % or Previous-slab window not started yet (owner 3-Nov-2026) names only its target and its first day,
       its amount "—", never ₹0; its started windows read exactly as before. */
    const fixed = { target: 120000, actual: 17000, net_value: 9000, achievement_pct: 14.2, slab_down: 0, gates: [], pay: 300, negative_cut: 100, total: 200, periods_count: 3, periods: [
        { ...MID.periods[0] }, { ...MID.periods[1], negative_cut: 100, cut_rate: 10, total: -100 }, { ...AHEAD(3, '21', '31'), final_value: undefined }] };
    const fixedText = textOf(renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: fixed }));
    assert.match(fixedText, / P3 · 21–31 Oct target ₹40k · starts 21 Oct —$/);
    const fixedStarted = textOf(renderHead({ headKey: 'kitty', label: 'Kitty', rowOpen: true, h: { ...fixed, periods: fixed.periods.slice(0, 2) } }));
    assert.equal(fixedText.slice(0, fixedText.indexOf(' P3 · ')), fixedStarted);
});

/* ── The page drawn (owner 9-Oct-2026, round 2) ────────────────────────────
 * Three things only the whole page decides: which tab carries the "plan is
 * not saved" notice, where a refused Finalize is shown, and which rupee format
 * each head bar is given. So the page is bundled a second time, the way
 * rso-incentive-model.test.mjs bundles Set RSO Incentive: the network, the
 * session and the month filter are stand-ins, and for the page's own module
 * only, useState is a store that survives between renders, so pressing one of
 * the page's own handlers (a tab, Finalize, the dialog's confirm, Download
 * CSV) shows in the next draw. A server render opens no dialog and saves no
 * file: the page's Button notes its props on the way to the real Button, and
 * the confirm dialog, a download and a toast are noted instead of shown.
 * Built on first use. */
const PAGE_PATH = '/src/pages/targets/RsoIncentivePayout.jsx';
/* Replaced for the page's own imports only; every other module keeps the real one. */
const PAGE_ONLY = { '/src/anvatrix/Button.jsx': 'button-for-the-page', '/src/utils/csv.js': 'csv-for-the-page', '/src/api/queryClient.js': 'query-client-for-the-page' };
const STAND_INS = {
    /* A payout dropped from the cache (owner 16-Oct-2026, Undo finalize) reads as one being worked out: no data, loading. */
    '/src/hooks/useApiQuery.js': `export const useApiQuery = (key) => ({ data: key[1] === 'branches' ? globalThis.__payoutPage.branches : globalThis.__payoutPage.payout,
        loading: key[1] !== 'branches' && globalThis.__payoutPage.payout == null, error: null, backgroundError: null, isFetching: false, updatedAt: null,
        refetch() { globalThis.__payoutPage.refetches.push(key); } });`,
    /* The page's cache: what it drops is noted, and its payout is gone until the test serves the next one. */
    'query-client-for-the-page': `export const queryClient = { getQueryState: () => undefined,
        resetQueries: (filters) => { globalThis.__payoutPage.resets.push(filters); globalThis.__payoutPage.payout = null; return Promise.resolve(); } };`,
    '/src/context/AuthContext.jsx': 'export const useAuth = () => ({ user: globalThis.__payoutPage.user });',
    '/src/pages/targets/TargetMonthFilter.jsx': 'export const TargetMonthFilter = () => null;',
    '/src/api/targets.js': `export const targetsApi = { finalizeIncentive: (...sent) => globalThis.__payoutPage.finalize(...sent),
        unfinalizeIncentive: (...sent) => globalThis.__payoutPage.unfinalize(...sent) };`,
    '/src/components/ui/ConfirmDialog.jsx': 'export const ConfirmDialog = (props) => { globalThis.__payoutPage.dialog = props; return null; };',
    /* The reason dialog (owner 16-Oct-2026, Undo finalize) draws through a portal too: noted, never drawn. */
    '/src/components/ui/ConfirmWithReasonDialog.jsx': 'export const ConfirmWithReasonDialog = (props) => { globalThis.__payoutPage.reasonDialog = props; return null; }; export default ConfirmWithReasonDialog;',
    'button-for-the-page': `
        import { createElement } from 'react';
        import { Button as PageButton } from './src/anvatrix/Button.jsx';
        export const Button = (props) => { globalThis.__payoutPage.buttons.set(props.label, props); return createElement(PageButton, props); };`,
    'csv-for-the-page': `
        export * from './src/utils/csv.js';
        export const downloadCsv = (name, csv) => { globalThis.__payoutPage.downloads.push({ name, csv }); };`,
    'toast-for-the-page': 'export default { success: (text) => { globalThis.__payoutPage.toasts.push(text); } };',
    'react-for-the-page': `
        export * from 'react';
        const cells = []; let at = 0;
        export const pageHooks = { newPage() { cells.length = 0; }, beginRender() { at = 0; } };
        export const useState = (initial) => {
            const cell = at++;
            if (!(cell in cells)) cells[cell] = typeof initial === 'function' ? initial() : initial;
            return [cells[cell], (value) => { cells[cell] = typeof value === 'function' ? value(cells[cell]) : value; }];
        };
        export const useEffect = () => {};`,
};
const pageStandIns = {
    name: 'payout-page-stand-ins',
    setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
            if (!args.importer || args.namespace === 'stand-in') return null;
            const fromPage = args.importer.replace(/\\/g, '/').endsWith(PAGE_PATH);
            if (args.path === 'page-hooks' || (args.path === 'react' && fromPage)) return { path: 'react-for-the-page', namespace: 'stand-in' };
            if (args.path === 'react-hot-toast' && fromPage) return { path: 'toast-for-the-page', namespace: 'stand-in' };
            if (!args.path.startsWith('.')) return null;
            const file = path.resolve(args.resolveDir, args.path).replace(/\\/g, '/');
            const own = fromPage && Object.keys(PAGE_ONLY).find((key) => file.endsWith(key));
            const name = own ? PAGE_ONLY[own] : Object.keys(STAND_INS).find((key) => file.endsWith(key));
            return name ? { path: name, namespace: 'stand-in' } : null;
        });
        build.onLoad({ filter: /.*/, namespace: 'stand-in' }, (args) => ({ contents: STAND_INS[args.path], loader: 'js', resolveDir: webRoot }));
    },
};
const pageEntry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import RsoIncentivePayout from './src/pages/targets/RsoIncentivePayout.jsx';
export { pageHooks } from 'page-hooks';
export const renderPage = (month) => renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: ['/sales/incentive?month=' + month] }, createElement(RsoIncentivePayout)));
`;
let pageBundle;
const loadPage = () => (pageBundle ||= (async () => {
    const built = await createRequire(import.meta.url)('esbuild').build({
        stdin: { contents: pageEntry, resolveDir: webRoot, loader: 'jsx' },
        bundle: true,
        format: 'esm',
        platform: 'node',
        write: false,
        jsx: 'automatic',
        loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
        /* react-dom/server's CommonJS build requires Node built-ins at run time. */
        banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(webRoot, 'package.json')).href)});` },
        plugins: [pageStandIns],
        logLevel: 'silent',
    });
    return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
})());

const PAGE_MONTH = '2026-10';
const PAGE_BRANCHES = [{ id: 1, code: 'QA1', name: 'Synthetic One' }, { id: 2, code: 'QA2', name: 'Synthetic Two' }];
/** The Incentive (₹) page as `role` sees `payout` (every tab is answered with
 *  it). draw() is the page's markup as it now stands; press(label) presses one
 *  of the page's own buttons as last drawn; state holds what the page handed
 *  to the dialog, the Finalize call, the download and the toast. A Finalize
 *  is answered with `refusal`. An Undo finalize (owner 16-Oct-2026) is
 *  answered with `undo`: { reply } or { refusal }. */
const openPayoutPage = async ({ role, payout, refusal, undo = { reply: { unfinalized: true } } }) => {
    const { renderPage, pageHooks } = await loadPage();
    const state = {
        user: { id: 990001, role }, branches: PAGE_BRANCHES, payout,
        buttons: new Map(), dialog: null, reasonDialog: null, finalizeCalls: [], unfinalizeCalls: [], downloads: [], toasts: [], refetches: [], resets: [],
        finalize: (...sent) => { state.finalizeCalls.push(sent); return Promise.reject(refusal); },
        unfinalize: (...sent) => { state.unfinalizeCalls.push(sent); return 'refusal' in undo ? Promise.reject(undo.refusal) : Promise.resolve(undo.reply); },
    };
    globalThis.__payoutPage = state;
    pageHooks.newPage();
    return {
        state,
        draw() { pageHooks.beginRender(); state.buttons.clear(); return renderPage(PAGE_MONTH); },
        press(label) {
            const button = state.buttons.get(label);
            assert.ok(button, `the page has no "${label}" button`);
            assert.notEqual(button.disabled, true, `"${label}" cannot be pressed`);
            return button.onClick();
        },
    };
};
/* The bars of one block of the page ("Incentive by head", or one showroom's split), each as [head, ₹, share, tone]. */
const barsOf = (html, id) => {
    const start = html.indexOf(`id="${id}"`);
    assert.ok(start > 0, `the page drew no "${id}"`);
    const block = html.slice(start);
    const end = block.search(/<section|<\/section>|<div class="tgx-shroom /);
    return [...block.slice(0, end < 0 ? block.length : end).matchAll(/<div class="tgx-bd-row"><span class="tgx-bd-label">([^<]*)<\/span><span class="tgx-bd-track" aria-hidden="true"><span class="tgx-bd-fill" style="width:[^;"]*;background:([^"]*)"><\/span><\/span><span class="tgx-bd-val tgx-ach">([^<]*)<\/span><span class="tgx-bd-pct">([^<]*)<\/span>/g)]
        .map(([, head, tone, amount, share]) => [head, amount, share, tone]);
};
/* The page's month-level notices that are only words (the plan notice is one), and its Finalize error. */
const noticesOf = (html) => [...html.matchAll(/<div class="tgx-feedback tgx-feedback--warning" role="status"><p>([^<]*)<\/p><\/div>/g)].map((match) => textOf(match[1]));
const finalizeErrorsOf = (html) => [...html.matchAll(/<p class="tgx-feedback" role="alert">([^<]*)<\/p>/g)].map((match) => textOf(match[1]));

/* October as the engine sends it. QA-1 earned on three bills; one of them (1024, Gold Plain, ₹25) was sold with QA-2, so
   each has ₹12.50 of it. QA-1's Diamond head carries paise of its own (0.8% of ₹4,00,050), as any slab pay can. */
const DIAMOND_PAISE = { ...SHARE, actual: 400050, slab_pay: 3200.4, total: 3700.4 };
const OTHER_HALF = { ...NO_BILLS, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5, list: [BILLS.list[2]] };
const pageRow = (code, branchId, total, heads) => ({ rso_key: `E:${code}`, emp_code: code, name: `Synthetic ${code}`, branch_id: branchId, branch_code: `QA${branchId}`,
    total, base_incentive: total, heads });
const ROW_ONE = pageRow('QA-1', 1, 3862.9, { diamond: DIAMOND_PAISE, kitty_bill: BILLS });
const ROW_TWO = pageRow('QA-2', 2, 12.5, { kitty_bill: OTHER_HALF });
const pagePayout = (rows, extra = {}) => ({ month: PAGE_MONTH, scheme: { status: 'draft' }, locked: false, finalized: false, not_rso: [],
    grandTotal: Math.round(rows.reduce((sum, row) => sum + row.total, 0) * 100) / 100, computed_at: '2026-10-09T04:18:00.000Z', rows, ...extra });

test('owner 9-Oct-2026, the page drawn: the Kitty on bill bar keeps its paise, as its card does; every other head bar stays in whole rupees', async () => {
    /* The reviewer's case: an RSO's own page (the server sends only their row), half of one ₹25 bill and nothing else.
       The card said ₹12.50 while "Incentive by head" and the showroom's split said ₹13 for the same head. */
    const own = await openPayoutPage({ role: 'user', payout: pagePayout([ROW_TWO]) });
    const ownPage = own.draw();
    assert.match(textOf(ownPage), /Kitty on bill ₹12\.50 1 bill with Kitty at 50% or more of the bill · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    assert.deepEqual(barsOf(ownPage, 'tgx-by-head'), [['Kitty on bill', '₹12.50', '100%', 'var(--ink-muted)']]);
    assert.deepEqual(barsOf(ownPage, 'tgx-shroom-QA2'), [['Kitty on bill', '₹12.50', '100%', 'var(--ink-muted)']]);
    assert.deepEqual(barsOf(ownPage, 'tgx-shroom-QA1'), [], 'a showroom with nobody on the payout has no split');

    /* An admin sees both RSOs. The two halves are the bill's ₹25 again, so the head is a whole ₹175 and reads as one;
       inside QA1 it is QA-1's own ₹162.50. Diamond's ₹3,700.40 stays ₹3,700: only Kitty on bill is shared out in paise. */
    const all = await openPayoutPage({ role: 'admin', payout: pagePayout([ROW_ONE, ROW_TWO]) });
    const allPage = all.draw();
    assert.deepEqual(barsOf(allPage, 'tgx-by-head'), [['Diamond', '₹3,700', '95.5%', 'var(--brand)'], ['Kitty on bill', '₹175', '4.5%', 'var(--ink-muted)']]);
    assert.deepEqual(barsOf(allPage, 'tgx-shroom-QA1'), [['Diamond', '₹3,700', '95.8%', 'var(--brand)'], ['Kitty on bill', '₹162.50', '4.2%', 'var(--ink-muted)']]);
    assert.deepEqual(barsOf(allPage, 'tgx-shroom-QA2'), [['Kitty on bill', '₹12.50', '100%', 'var(--ink-muted)']]);
    /* The staff tabs have their own head list: no Kitty on bill bar, and their bars are in whole rupees as before. */
    all.press('Showroom Manager');
    assert.deepEqual(barsOf(all.draw(), 'tgx-by-head'), [['Diamond', '₹3,700', '95.5%', 'var(--brand)']]);
});

test('owner 10-Oct-2026, the page drawn: a month on MRP says so on every card and in its file; a month without the key is the released page', async () => {
    /* While the month's rule is on MRP the engine names the base on every RSO's head, right after min_share_pct. */
    const onMrp = ({ bills, min_share_pct, ...rest }) => ({ bills, min_share_pct, base: 'mrp_with_tax', ...rest });
    const fileOf = (page) => { page.press('Download CSV'); return page.state.downloads.at(-1).csv.split('\n'); };
    const note = (words) => `# Kitty on bill,"A flat amount for each sale bill on which Kitty (SLS + Draw discount) is 50% or more of ${words}, shared equally between the RSOs who sold on the bill."`;
    const notesOf = (lines) => lines.filter((line) => line.startsWith('# Kitty on bill,'));

    /* October as released: no key on any head. */
    const releasedMonth = await openPayoutPage({ role: 'admin', payout: pagePayout([ROW_ONE, ROW_TWO]) });
    const releasedPage = releasedMonth.draw();
    const releasedFile = fileOf(releasedMonth);
    /* The same month, the same bills and the same rupees, with the rule on MRP. */
    const mrpMonth = await openPayoutPage({ role: 'admin', payout: pagePayout([
        { ...ROW_ONE, heads: { ...ROW_ONE.heads, kitty_bill: MRP_BILLS } }, { ...ROW_TWO, heads: { kitty_bill: onMrp(OTHER_HALF) } }]) });
    const mrpPage = mrpMonth.draw();
    const mrpFile = fileOf(mrpMonth);

    /* Both RSOs' cards say what the share is measured against. */
    assert.match(textOf(mrpPage), /Kitty on bill ₹162\.50 3 bills with Kitty at 50% or more of the MRP · Diamond 1 bill ₹100 · Antique 1 bill ₹50 · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    assert.match(textOf(mrpPage), /Kitty on bill ₹12\.50 1 bill with Kitty at 50% or more of the MRP · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    /* Those words are the whole difference: every rupee, bar and total and the hint under the list are the released page's. */
    assert.equal(releasedPage.split('or more of the bill · ').length, 3, 'the released page draws two Kitty on bill cards');
    assert.equal(mrpPage, releasedPage.replaceAll('or more of the bill · ', 'or more of the MRP · '));
    assert.doesNotMatch(releasedPage, /MRP/);
    assert.deepEqual(barsOf(mrpPage, 'tgx-by-head'), [['Diamond', '₹3,700', '95.5%', 'var(--brand)'], ['Kitty on bill', '₹175', '4.5%', 'var(--ink-muted)']]);

    /* The file says it in its report block, in one sentence; the released month's file keeps the released sentence. */
    assert.deepEqual(notesOf(mrpFile), [note('the bill\'s MRP with tax')]);
    assert.deepEqual(notesOf(releasedFile), [note('the bill value')]);
    assert.ok(mrpFile.indexOf(notesOf(mrpFile)[0]) < mrpFile.indexOf('# Rows,2'), 'the note sits inside the report block');
    /* Nothing else in the file follows the base: the same columns, the same rows, the same other notes. */
    const steady = (lines) => lines.filter((line) => !/^# (Generated at|Kitty on bill),/.test(line));
    assert.deepEqual(steady(mrpFile), steady(releasedFile));
    assert.ok(steady(mrpFile).includes('Emp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)'), mrpFile.join('\n'));

    /* An RSO's own page on MRP (the server sends only their row) says it too, on the card and in the file. */
    const own = await openPayoutPage({ role: 'user', payout: pagePayout([{ ...ROW_TWO, heads: { kitty_bill: onMrp(OTHER_HALF) } }]) });
    assert.match(textOf(own.draw()), /Kitty on bill ₹12\.50 1 bill with Kitty at 50% or more of the MRP · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    assert.deepEqual(notesOf(fileOf(own)), [note('the bill\'s MRP with tax')]);
});

test('owner 10-Oct-2026, midday, the page drawn: a month on the new method says so on every card and in its file; a month still on the old method is the released page', async () => {
    const fileOf = (page) => { page.press('Download CSV'); return page.state.downloads.at(-1).csv.split('\n'); };
    const notesOf = (lines) => lines.filter((line) => line.startsWith('# Kitty on bill,'));
    const releasedNote = '# Kitty on bill,"A flat amount for each sale bill on which Kitty (SLS + Draw discount) is 50% or more of the bill value, shared equally between the RSOs who sold on the bill."';
    const upsellNote = (times) => `# Kitty on bill,"A flat amount for each sale bill whose invoice amount is ${times} the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill."`;
    const steady = (lines) => lines.filter((line) => !/^# (Generated at|Kitty on bill),/.test(line));

    /* October while its saved rule is still on the old method: no `method` on any head. */
    const releasedMonth = await openPayoutPage({ role: 'admin', payout: pagePayout([ROW_ONE, ROW_TWO]) });
    const releasedPage = releasedMonth.draw();
    const releasedFile = fileOf(releasedMonth);
    /* The same month with the same bills and the same rupees once the rule is on the new method: the engine names it on
       every RSO's head, with the month's number. */
    const upsellMonth = await openPayoutPage({ role: 'admin', payout: pagePayout([
        { ...ROW_ONE, heads: { ...ROW_ONE.heads, kitty_bill: asUpsell(BILLS) } }, { ...ROW_TWO, heads: { kitty_bill: asUpsell(OTHER_HALF) } }]) });
    const upsellPage = upsellMonth.draw();
    const upsellFile = fileOf(upsellMonth);

    /* Both RSOs' cards say what a bill qualified on. */
    assert.match(textOf(upsellPage), /Kitty on bill ₹162\.50 3 bills at 2 times the SLS amount or more · Diamond 1 bill ₹100 · Antique 1 bill ₹50 · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    assert.match(textOf(upsellPage), /Kitty on bill ₹12\.50 1 bill at 2 times the SLS amount or more · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    /* Those words are the whole difference: every rupee, bar and total and the hint under the list are the released page's. */
    assert.equal(releasedPage.split('with Kitty at 50% or more of the bill · ').length, 3, 'the released page draws two Kitty on bill cards');
    assert.equal(upsellPage, releasedPage.replaceAll('with Kitty at 50% or more of the bill · ', 'at 2 times the SLS amount or more · '));
    assert.doesNotMatch(upsellPage, /with Kitty|or more of the/);
    assert.doesNotMatch(releasedPage, /SLS amount|times/);
    assert.deepEqual(barsOf(upsellPage, 'tgx-by-head'), [['Diamond', '₹3,700', '95.5%', 'var(--brand)'], ['Kitty on bill', '₹175', '4.5%', 'var(--ink-muted)']]);
    assert.deepEqual(barsOf(upsellPage, 'tgx-shroom-QA1'), [['Diamond', '₹3,700', '95.8%', 'var(--brand)'], ['Kitty on bill', '₹162.50', '4.2%', 'var(--ink-muted)']]);
    assert.deepEqual(barsOf(upsellPage, 'tgx-shroom-QA2'), [['Kitty on bill', '₹12.50', '100%', 'var(--ink-muted)']]);

    /* The file says it in its report block, in one sentence that names the report both amounts are read from; the file
       of the month on the old method keeps the released sentence. */
    assert.deepEqual(notesOf(upsellFile), [upsellNote('2 times')]);
    assert.deepEqual(notesOf(releasedFile), [releasedNote]);
    assert.ok(upsellFile.indexOf(upsellNote('2 times')) < upsellFile.indexOf('# Rows,2'), 'the note sits inside the report block');
    /* Nothing else in the file follows the method: the same columns, the same rows, the same other notes. */
    assert.deepEqual(steady(upsellFile), steady(releasedFile));
    assert.ok(steady(upsellFile).includes('Emp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)'), upsellFile.join('\n'));

    /* Three RSOs of the owner's ten rows of 2-Oct-2026, as an admin sees them: RSO 177 with three bills (₹75), RSO 164
       with one (₹25), and RSO 194, whose two bills were paid in full by SLS, with none. */
    const one = { ...UPSELL_BILLS, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25, list: [upsellBill('6877', 385451, 32000, 12.04)] };
    const owner = await openPayoutPage({ role: 'admin', payout: pagePayout([
        pageRow('177', 1, 75, { kitty_bill: UPSELL_BILLS }), pageRow('164', 1, 25, { kitty_bill: one }), pageRow('194', 1, 0, { kitty_bill: NO_UPSELL_BILLS })]) });
    const ownerPage = owner.draw();
    assert.match(textOf(ownerPage), /Kitty on bill ₹75 3 bills at 2 times the SLS amount or more · Gold Plain 3 bills ₹75 Bill-wise list/);
    assert.match(textOf(ownerPage), /Kitty on bill ₹25 1 bill at 2 times the SLS amount or more · Gold Plain 1 bill ₹25 Bill-wise list/);
    assert.match(textOf(ownerPage), /Kitty on bill ₹0 no qualifying bill/);
    assert.deepEqual(barsOf(ownerPage, 'tgx-by-head'), [['Kitty on bill', '₹100', '100%', 'var(--ink-muted)']]);
    const ownerFile = fileOf(owner);
    assert.deepEqual(notesOf(ownerFile), [upsellNote('2 times')]);
    const ownerHeader = ownerFile.indexOf('Emp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)');
    assert.deepEqual(ownerFile.slice(ownerHeader + 1, ownerHeader + 4), [
        '"=""177""",Synthetic 177,QA1,0,0,0,75,0,0,75',
        '"=""164""",Synthetic 164,QA1,0,0,0,25,0,0,25',
        '"=""194""",Synthetic 194,QA1,0,0,0,0,0,0,0',
    ]);

    /* An RSO's own page on the new method (the server sends only their row) says it too, on the card and in the file.
       The file of an RSO with no qualifying bill does as well: the head still names the method and the month's number. */
    const own = await openPayoutPage({ role: 'user', payout: pagePayout([{ ...ROW_TWO, heads: { kitty_bill: asUpsell(OTHER_HALF) } }]) });
    assert.match(textOf(own.draw()), /Kitty on bill ₹12\.50 1 bill at 2 times the SLS amount or more · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    assert.deepEqual(notesOf(fileOf(own)), [upsellNote('2 times')]);
    const ownNone = await openPayoutPage({ role: 'user', payout: pagePayout([pageRow('194', 1, 0, { kitty_bill: { ...NO_UPSELL_BILLS, min_multiple: 3 } })]) });
    assert.match(textOf(ownNone.draw()), /Kitty on bill ₹0 no qualifying bill/);
    assert.deepEqual(notesOf(fileOf(ownNone)), [upsellNote('3 times')]);

    /* A month whose head names a method this page does not know, and carries no figure of the old method: the card and
       the file say the rule was not reported. No sentence about Kitty, a share or the SLS amount is made up, and the
       rupees are the engine's own. */
    const next = await openPayoutPage({ role: 'admin', payout: pagePayout([pageRow('177', 1, 75, { kitty_bill: { ...UPSELL_BILLS, method: 'next_rule' } })]) });
    const nextPage = next.draw();
    assert.match(textOf(nextPage), /Kitty on bill ₹75 3 bills, rule not reported · Gold Plain 3 bills ₹75 Bill-wise list/);
    assert.doesNotMatch(nextPage, /with Kitty|SLS amount|times the|or more/);
    assert.deepEqual(notesOf(fileOf(next)), ['# Kitty on bill,A flat amount for each qualifying sale bill (rule not reported).']);
});

test('owner 10-Oct-2026, afternoon, the page drawn: a month saved by upsell % says so on every card and in its file; a month saved as a number of times, or still on the old method, is the released page', async () => {
    const fileOf = (page) => { page.press('Download CSV'); return page.state.downloads.at(-1).csv.split('\n'); };
    const notesOf = (lines) => lines.filter((line) => line.startsWith('# Kitty on bill,'));
    const releasedNote = '# Kitty on bill,"A flat amount for each sale bill on which Kitty (SLS + Draw discount) is 50% or more of the bill value, shared equally between the RSOs who sold on the bill."';
    const timesNote = '# Kitty on bill,"A flat amount for each sale bill whose invoice amount is 2 times the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill."';
    const pctNote = (pct) => `# Kitty on bill,"A flat amount for each sale bill whose upsell, (invoice amount − SLS paid) ÷ invoice amount, is ${pct} or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill."`;
    const steady = (lines) => lines.filter((line) => !/^# (Generated at|Kitty on bill),/.test(line));
    const october = (first, second) => openPayoutPage({ role: 'admin', payout: pagePayout([{ ...ROW_ONE, heads: { ...ROW_ONE.heads, kitty_bill: first } }, { ...ROW_TWO, heads: { kitty_bill: second } }]) });

    /* October three ways, with the same bills and the same rupees. Its rule still on the old method: no `method` on any head. */
    const releasedMonth = await october(BILLS, OTHER_HALF);
    const releasedPage = releasedMonth.draw();
    const releasedFile = fileOf(releasedMonth);
    /* Saved by the midday release and not saved again since: the method and `min_multiple` on every RSO's head. */
    const timesMonth = await october(asUpsell(BILLS), asUpsell(OTHER_HALF));
    const timesPage = timesMonth.draw();
    const timesFile = fileOf(timesMonth);
    /* Saved by upsell %: the method and `min_upsell_pct` on every RSO's head. */
    const pctMonth = await october(asUpsellPct(BILLS), asUpsellPct(OTHER_HALF));
    const pctPage = pctMonth.draw();
    const pctFile = fileOf(pctMonth);

    /* Both RSOs' cards say what a bill qualified on, in the owner's terms. */
    assert.match(textOf(pctPage), /Kitty on bill ₹162\.50 3 bills with an upsell of 50% or more · Diamond 1 bill ₹100 · Antique 1 bill ₹50 · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    assert.match(textOf(pctPage), /Kitty on bill ₹12\.50 1 bill with an upsell of 50% or more · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    /* Those words are the whole difference from either other page: every rupee, bar and total and the hint under the list are the same. */
    assert.equal(timesPage.split('at 2 times the SLS amount or more · ').length, 3, 'the page of a month saved as a number of times draws two Kitty on bill cards');
    assert.equal(pctPage, timesPage.replaceAll('at 2 times the SLS amount or more · ', 'with an upsell of 50% or more · '));
    assert.equal(pctPage, releasedPage.replaceAll('with Kitty at 50% or more of the bill · ', 'with an upsell of 50% or more · '));
    assert.doesNotMatch(pctPage, /with Kitty|or more of the|times the SLS/);
    /* A month that was not saved again is the page as released: the midday words on the one, the old method's on the
       other, and no word of an upsell % on either. */
    assert.equal(timesPage, releasedPage.replaceAll('with Kitty at 50% or more of the bill · ', 'at 2 times the SLS amount or more · '));
    assert.doesNotMatch(`${timesPage} ${releasedPage}`, /upsell/);
    assert.deepEqual(barsOf(pctPage, 'tgx-by-head'), [['Diamond', '₹3,700', '95.5%', 'var(--brand)'], ['Kitty on bill', '₹175', '4.5%', 'var(--ink-muted)']]);
    assert.deepEqual(barsOf(pctPage, 'tgx-shroom-QA1'), [['Diamond', '₹3,700', '95.8%', 'var(--brand)'], ['Kitty on bill', '₹162.50', '4.2%', 'var(--ink-muted)']]);
    assert.deepEqual(barsOf(pctPage, 'tgx-shroom-QA2'), [['Kitty on bill', '₹12.50', '100%', 'var(--ink-muted)']]);

    /* The file says it in its report block, in one sentence that gives the owner's formula in words and names the
       report both amounts are read from; the other two months' files keep the released sentences. */
    assert.deepEqual(notesOf(pctFile), [pctNote('50%')]);
    assert.deepEqual(notesOf(timesFile), [timesNote]);
    assert.deepEqual(notesOf(releasedFile), [releasedNote]);
    assert.ok(pctFile.indexOf(pctNote('50%')) < pctFile.indexOf('# Rows,2'), 'the note sits inside the report block');
    /* Nothing else in the file follows the form the rule is saved in: the same columns, the same rows, the same other notes. */
    assert.deepEqual(steady(pctFile), steady(timesFile));
    assert.deepEqual(steady(pctFile), steady(releasedFile));
    assert.ok(steady(pctFile).includes('Emp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)'), pctFile.join('\n'));

    /* Three RSOs of the owner's ten rows of 2-Oct-2026, as an admin sees them: RSO 177 with three bills (₹75), RSO 164
       with one (₹25), and RSO 194, whose two bills were paid in full by SLS (an upsell of 0%), with none. */
    const one = { ...UPSELL_PCT_BILLS, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25, list: [upsellPctBill('6877', 385451, 32000, 91.69)] };
    const owner = await openPayoutPage({ role: 'admin', payout: pagePayout([
        pageRow('177', 1, 75, { kitty_bill: UPSELL_PCT_BILLS }), pageRow('164', 1, 25, { kitty_bill: one }), pageRow('194', 1, 0, { kitty_bill: NO_UPSELL_PCT_BILLS })]) });
    const ownerPage = owner.draw();
    assert.match(textOf(ownerPage), /Kitty on bill ₹75 3 bills with an upsell of 50% or more · Gold Plain 3 bills ₹75 Bill-wise list/);
    assert.match(textOf(ownerPage), /Kitty on bill ₹25 1 bill with an upsell of 50% or more · Gold Plain 1 bill ₹25 Bill-wise list/);
    assert.match(textOf(ownerPage), /Kitty on bill ₹0 no qualifying bill/);
    assert.deepEqual(barsOf(ownerPage, 'tgx-by-head'), [['Kitty on bill', '₹100', '100%', 'var(--ink-muted)']]);
    const ownerFile = fileOf(owner);
    assert.deepEqual(notesOf(ownerFile), [pctNote('50%')]);
    const ownerHeader = ownerFile.indexOf('Emp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)');
    assert.deepEqual(ownerFile.slice(ownerHeader + 1, ownerHeader + 4), [
        '"=""177""",Synthetic 177,QA1,0,0,0,75,0,0,75',
        '"=""164""",Synthetic 164,QA1,0,0,0,25,0,0,25',
        '"=""194""",Synthetic 194,QA1,0,0,0,0,0,0,0',
    ]);

    /* An RSO's own page (the server sends only their row) says it too, on the card and in the file. The file of an RSO
       with no qualifying bill does as well: the head still carries the method and the month's number, here 60. */
    const own = await openPayoutPage({ role: 'user', payout: pagePayout([{ ...ROW_TWO, heads: { kitty_bill: asUpsellPct(OTHER_HALF) } }]) });
    assert.match(textOf(own.draw()), /Kitty on bill ₹12\.50 1 bill with an upsell of 50% or more · Gold Plain 1 bill ₹12\.50 Bill-wise list/);
    assert.deepEqual(notesOf(fileOf(own)), [pctNote('50%')]);
    const ownNone = await openPayoutPage({ role: 'user', payout: pagePayout([pageRow('194', 1, 0, { kitty_bill: { ...NO_UPSELL_PCT_BILLS, min_upsell_pct: 60 } })]) });
    assert.match(textOf(ownNone.draw()), /Kitty on bill ₹0 no qualifying bill/);
    assert.deepEqual(notesOf(fileOf(ownNone)), [pctNote('60%')]);

    /* A month by upsell % whose number was not sent: the card and the file say so in words. No number is made up on the
       page (50 is only what the form is pre-filled with), and the rupees are the engine's own. */
    const noNumber = await openPayoutPage({ role: 'admin', payout: pagePayout([pageRow('177', 1, 75, { kitty_bill: { ...UPSELL_PCT_BILLS, min_upsell_pct: null } })]) });
    const noNumberPage = noNumber.draw();
    assert.match(textOf(noNumberPage), /Kitty on bill ₹75 3 bills with an upsell of the set upsell % or more · Gold Plain 3 bills ₹75 Bill-wise list/);
    assert.doesNotMatch(noNumberPage, /upsell of \d|times the SLS/);
    assert.deepEqual(notesOf(fileOf(noNumber)), [pctNote('the set upsell %')]);
});

test('owner 9-Oct-2026, the page drawn: the "plan is not saved" notice is on the RSO tab only, above the list and in its file; a refused Finalize shows the server\'s words', async () => {
    const notSaved = (basis) => `This month's incentive plan is not saved yet. It is worked out on ${basis} until it is saved on Set RSO Incentive.`;
    const refused = 'Save this month\'s plan on Set RSO Incentive before finalizing. It is still worked out on last month\'s plan.';
    const page = await openPayoutPage({ role: 'admin', payout: pagePayout([ROW_ONE, ROW_TWO], { plan_source: 'last_month' }),
        refusal: { response: { status: 409, data: { message: refused, code: 'INCENTIVE_PLAN_NOT_SAVED' } } } });
    let html = page.draw();
    /* One notice, in the spec's words, with the month-level notices: under the toolbar, above the class tabs and the list. */
    assert.deepEqual(noticesOf(html), [notSaved('last month\'s plan')]);
    const noticeAt = (markup) => markup.indexOf('<div class="tgx-feedback tgx-feedback--warning" role="status">');
    assert.ok(noticeAt(html) > html.indexOf('class="tva-toolbar"') && noticeAt(html) < html.indexOf('role="tablist"') && html.indexOf('role="tablist"') < html.indexOf('id="tgx-payout-list"'),
        'the notice is not above the tabs and the list');
    assert.deepEqual(finalizeErrorsOf(html), []);

    /* Finalize is still offered (the server decides), asks first, and the server's refusal is shown where every Finalize
       error is: above the notice, in the server's own sentence. Nothing is said to be finalized. */
    page.press('Finalize & Save');
    html = page.draw();
    assert.equal(page.state.dialog.open, true, 'Finalize did not ask first');
    assert.deepEqual(page.state.finalizeCalls, []);
    await page.state.dialog.onConfirm();
    html = page.draw();
    assert.deepEqual(page.state.finalizeCalls, [[PAGE_MONTH, 'rso']]);
    assert.deepEqual(finalizeErrorsOf(html), [refused]);
    assert.ok(html.indexOf('<p class="tgx-feedback" role="alert">') < noticeAt(html), 'the refusal is not with the Finalize errors');
    assert.equal(page.state.dialog.open, false);
    assert.deepEqual(page.state.toasts, []);
    assert.deepEqual(noticesOf(html), [notSaved('last month\'s plan')]);
    assert.equal(page.state.buttons.get('Finalize & Save').disabled, false, 'Finalize can be tried again once the plan is saved');

    /* The file of such a month says the same, inside its report block. */
    page.press('Download CSV');
    const rsoFile = page.state.downloads.at(-1);
    assert.equal(rsoFile.name, `incentive-rso-${PAGE_MONTH}.csv`);
    const rsoLines = rsoFile.csv.split('\n');
    assert.ok(rsoLines.includes(`# Incentive plan,${notSaved('last month\'s plan')}`), rsoFile.csv);
    assert.ok(rsoLines.indexOf(`# Incentive plan,${notSaved('last month\'s plan')}`) < rsoLines.indexOf('# Rows,2'));

    /* The staff classes have no such plan: on their tabs the same reply draws no notice and adds no line to the file. */
    page.press('Showroom Manager');
    html = page.draw();
    assert.equal(page.state.buttons.get('Showroom Manager')['aria-selected'], true);
    assert.deepEqual(noticesOf(html), []);
    assert.doesNotMatch(textOf(html), /plan is not saved/);
    page.press('Download CSV');
    const staffFile = page.state.downloads.at(-1);
    assert.equal(staffFile.name, `incentive-store_manager-${PAGE_MONTH}.csv`);
    assert.equal(staffFile.csv.split('\n').some((line) => line.startsWith('# Incentive plan')), false);
    /* Back on the RSO tab it is there again. */
    page.press('RSO');
    assert.deepEqual(noticesOf(page.draw()), [notSaved('last month\'s plan')]);

    /* A month that never had a plan is worked out on the template, and says that instead. */
    const template = await openPayoutPage({ role: 'admin', payout: pagePayout([ROW_ONE], { plan_source: 'default' }) });
    assert.deepEqual(noticesOf(template.draw()), [notSaved('the built-in template')]);
    /* A saved month carries no plan_source, and neither does a finalized snapshot: nothing is drawn. */
    const saved = await openPayoutPage({ role: 'admin', payout: pagePayout([ROW_ONE]) });
    assert.deepEqual(noticesOf(saved.draw()), []);
    const snapshot = await openPayoutPage({ role: 'admin', payout: pagePayout([ROW_ONE], { finalized: true, finalized_at: '2026-10-09T04:18:00.000Z' }) });
    assert.deepEqual(noticesOf(snapshot.draw()), []);
    /* An Other Staff login opens on its own tab, the only one it has: no notice there either. */
    const otherStaff = await openPayoutPage({ role: 'other_staff', payout: pagePayout([ROW_TWO], { plan_source: 'last_month' }) });
    const otherStaffPage = otherStaff.draw();
    assert.deepEqual([...otherStaff.state.buttons.keys()].filter((label) => ['RSO', 'Showroom Manager', 'Floor Manager', 'Other Staff'].includes(label)), ['Other Staff']);
    assert.deepEqual(noticesOf(otherStaffPage), []);
});

test('owner 16-Oct-2026, the page drawn: a Super admin undoes a finalize from its snapshot with a reason; nobody else, no live month and no "View live" offers it', async () => {
    const snapshot = pagePayout([ROW_ONE, ROW_TWO], { finalized: true, finalized_at: '2026-10-09T04:18:00.000Z' });
    const hint = '“Undo finalize” removes this snapshot, so the month is worked out live again for everyone until it is finalized again.';
    const page = await openPayoutPage({ role: 'super_admin', payout: snapshot });
    let html = page.draw();
    /* Every tab has it: the RSO tab first, then the owner's case, the Showroom Manager tab. */
    assert.ok(page.state.buttons.has('Undo finalize') && page.state.buttons.has('Re-finalize') && page.state.buttons.has('View live'));
    assert.ok(textOf(html).includes(`Saved snapshot — finalized payout for Oct 2026 (frozen). “Re-finalize” recomputes and saves again; “View live” shows current numbers. ${hint}`), textOf(html));
    page.press('Showroom Manager');
    html = page.draw();
    assert.ok(page.state.buttons.has('Undo finalize'));
    assert.ok(textOf(html).includes(`Saved snapshot — finalized Showroom Manager payout for Oct 2026 (frozen). “Re-finalize” recomputes and saves again; “View live” shows current numbers. ${hint}`));
    assert.equal(page.state.reasonDialog.open, false, 'the reason dialog is open before it was asked for');

    /* It asks first, in the reason dialog Unlock uses: the class, the month, the snapshot that goes, and a reason. */
    page.press('Undo finalize');
    page.draw();
    const ask = page.state.reasonDialog;
    assert.equal(ask.open, true);
    assert.equal(ask.title, 'Undo finalize — Showroom Manager incentive, Oct 2026?');
    assert.equal(ask.message, 'The saved Showroom Manager snapshot for Oct 2026 (2 managers, ₹3,875) is removed. '
        + 'Everyone sees the live figures again until it is finalized again. The removed snapshot stays in the Change history on Set Staff Incentive.');
    assert.equal(ask.confirmLabel, 'Undo finalize');
    assert.equal(ask.reasonLabel, 'Reason (required)');
    assert.notEqual(ask.reasonRequired, false, 'the reason is optional');
    assert.equal(ask.maxLength, 500);
    assert.equal(ask.tone, 'danger');
    assert.deepEqual(page.state.unfinalizeCalls, [], 'it was sent before it was confirmed');

    /* Confirmed: the month, the class and the reason are sent, the toast says so, the dialog closes. */
    await ask.onConfirm('Finalized by mistake');
    html = page.draw();
    assert.deepEqual(page.state.unfinalizeCalls, [[PAGE_MONTH, 'store_manager', 'Finalized by mistake']]);
    assert.deepEqual(page.state.toasts, ['Finalize undone — Showroom Manager incentive for Oct 2026 is live again.']);
    assert.equal(page.state.reasonDialog.open, false);
    assert.deepEqual(finalizeErrorsOf(html), []);
    assert.deepEqual(page.state.finalizeCalls, [], 'an undo finalized something');
    /* The removed snapshot is dropped, not refetched in place (review, 16-Oct-2026): while the slow live figures are
       worked out the tab reads "Computing payout", with no "✓ Finalized", no Re-finalize and no Undo finalize to press
       again, and Finalize & Save waits for the live month. A failed read then shows its failure, never the snapshot. */
    assert.deepEqual(page.state.resets, [{ queryKey: ['targets', 'incentive-payout', { month: PAGE_MONTH, live: false, tab: 'store_manager' }], exact: true }]);
    assert.deepEqual(page.state.refetches, [], 'the snapshot was refetched in place');
    assert.match(html, /role="status" aria-label="Computing payout"/);
    assert.doesNotMatch(textOf(html), /✓ Finalized|Saved snapshot|₹3,875/);
    for (const gone of ['Re-finalize', 'Undo finalize', 'View live']) assert.equal(page.state.buttons.has(gone), false, `${gone} while the live month is read`);
    assert.equal(page.state.buttons.get('Finalize & Save')?.disabled, true, 'Finalize & Save before the live month is read');
    /* What the page reads next is the live month: a first "Finalize & Save", no undo, no snapshot note. */
    page.state.payout = pagePayout([ROW_ONE, ROW_TWO], { finalized_at: '2026-10-09T04:18:00.000Z' });
    html = page.draw();
    assert.ok(page.state.buttons.has('Finalize & Save'));
    for (const gone of ['Re-finalize', 'Undo finalize', 'View live']) assert.equal(page.state.buttons.has(gone), false, gone);
    assert.doesNotMatch(textOf(html), /Saved snapshot|Undo finalize|✓ Finalized/);

    /* A refused reason (422 REASON_*) stays on the dialog's field; nothing is said anywhere else. */
    const why = 'Give a reason to undo this finalize (at least 3 characters).';
    const short = await openPayoutPage({ role: 'super_admin', payout: snapshot, undo: { refusal: { response: { status: 422, data: { code: 'REASON_REQUIRED', message: why } } } } });
    short.draw(); short.press('Undo finalize'); short.draw();
    await short.state.reasonDialog.onConfirm('no');
    html = short.draw();
    assert.deepEqual(short.state.unfinalizeCalls, [[PAGE_MONTH, 'rso', 'no']]);
    assert.equal(short.state.reasonDialog.open, true, 'a refused reason closed the dialog');
    assert.equal(short.state.reasonDialog.error, why);
    assert.deepEqual(finalizeErrorsOf(html), []);
    assert.deepEqual(short.state.toasts, []);
    assert.deepEqual(short.state.resets, [], 'a refused reason dropped the snapshot it kept');

    /* Nothing to undo any more (409 NOT_FINALIZED: undone meanwhile): the server's words where a Finalize error is. */
    const nothing = 'This month\'s Showroom Manager incentive is not finalized; there is nothing to undo.';
    const late = await openPayoutPage({ role: 'super_admin', payout: snapshot, undo: { refusal: { response: { status: 409, data: { code: 'NOT_FINALIZED', message: nothing } } } } });
    late.draw(); late.press('Showroom Manager'); late.draw(); late.press('Undo finalize'); late.draw();
    await late.state.reasonDialog.onConfirm('Finalized by mistake');
    html = late.draw();
    assert.deepEqual(finalizeErrorsOf(html), [nothing]);
    assert.equal(late.state.reasonDialog.open, false);
    assert.deepEqual(late.state.toasts, []);
    /* The snapshot it still showed is gone on the server too: dropped, so nothing on it can be pressed again meanwhile. */
    assert.deepEqual(late.state.resets, [{ queryKey: ['targets', 'incentive-payout', { month: PAGE_MONTH, live: false, tab: 'store_manager' }], exact: true }]);
    assert.doesNotMatch(textOf(html), /✓ Finalized/);
    for (const gone of ['Re-finalize', 'Undo finalize']) assert.equal(late.state.buttons.has(gone), false, `${gone} after a 409`);

    /* An Admin re-finalizes and looks at the live figures, but is offered no undo, in no words; nor is a manager. */
    for (const role of ['admin', 'branch_manager']) {
        const other = await openPayoutPage({ role, payout: snapshot });
        html = other.draw();
        assert.equal(other.state.buttons.has('Undo finalize'), false, role);
        assert.equal(textOf(html).includes('Undo finalize'), false, role);
        if (role === 'admin') assert.ok(other.state.buttons.has('Re-finalize') && other.state.buttons.has('View live'));
        other.press('Showroom Manager');
        assert.equal(textOf(other.draw()).includes('Undo finalize'), false, role);
    }
    /* A Super admin is offered it only on a finalized snapshot: not on a live month, and not while viewing live. */
    const liveMonth = await openPayoutPage({ role: 'super_admin', payout: pagePayout([ROW_ONE]) });
    liveMonth.draw();
    assert.equal(liveMonth.state.buttons.has('Undo finalize'), false);
    const peek = await openPayoutPage({ role: 'super_admin', payout: snapshot });
    peek.draw(); peek.press('View live');
    html = peek.draw();
    assert.ok(peek.state.buttons.has('View saved'));
    assert.equal(peek.state.buttons.has('Undo finalize'), false, 'offered while viewing live');
});
