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
   numbers, a blank share blocks the save, and an admin's save returns the rule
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
   Owner 10-Oct-2026 (spec section 12): the "Kitty on bill" rule says what
   its minimum share is a share of, the bill's MRP with tax or its final sale
   price with tax ("Bill value from", saved with the rule, a Super admin's
   alone). A rule stored without the choice reads "Final price with tax" with
   the final-price sentence and tile caption; the select lists "MRP with tax"
   and then "Final price with tax"; choosing the other one changes the words,
   and the PUT body carries it; a rule stored on MRP opens on the MRP words; a
   month with no rule is pre-filled on MRP; an admin sees the choice as text
   and returns the rule exactly as it was loaded, with or without the key.
   The mock refuses what the API refuses there too (422 for a rule sent
   without the choice to a month on MRP, 400 for a choice it does not know).
   The "Rule and amounts" card, seven fields now, is measured field by field
   at 1920 / 1440 / 768 / 390 / 360 and at the rest of the ladder (1280 /
   1024 / 430), in Edit and as text: one top and one height per row, a
   visible one-line label on every field, each help line under its own
   control, the new field in one cell and never across the row, neither
   option cut off in the closed select, nothing past the card, one column at
   360, and at 1920 the rows [Rule | Min Kitty share % | Bill value from]
   [Gold Plain | Antique | Diamond] [Others items]. That measuring code is
   checked against four planted defects as well. What the summary tile does
   with its longer caption is measured too, and kept in the report. On
   Incentive (₹) a month on MRP says so in the summary line, on each bill row
   ("MRP ₹80,336 · Kitty ₹70,000 (87.13%) · …", the owner's draw bill) and in
   the CSV note, while every payout without the key keeps the released words.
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
const billRule = (patch = {}) => ({ enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100, mix: { ...BILL_MIX }, others_as: 'ignore', ...patch });
/* Owner 10-Oct-2026 (spec section 12): the rule carries `base`, what its minimum share is a share of. billRule()
   has no such key on purpose: it is a rule as the released code stored it, which is on the final sale price and
   must read and be returned that way. The words below are the specification's (12.4), per base: the option's
   label, the end of the rule sentence and the end of the summary tile's caption. */
const BILL_BASE = {
    mrp_with_tax: { label: 'MRP with tax', of: "the bill's MRP (with tax)", tile: 'MRP' },
    final_price_with_tax: { label: 'Final price with tax', of: "the bill's final sale price (with tax)", tile: 'final price' } };
const BILL_BASE_HELP = 'MRP: before discounts. Final: after.';
const baseOf = (rule) => rule?.base ?? 'final_price_with_tax';
const billRuleSentence = (share, base) => `A bill earns a flat amount when Kitty (SLS + Draw discount) is ${share}% or more of ${BILL_BASE[base].of}.`;
const billShareNotSet = (base) => `A bill earns a flat amount when Kitty (SLS + Draw discount) reaches the minimum share of ${BILL_BASE[base].of}; that share is not set.`;
const billTileCaption = (share, base) => `≥ ${share}% of ${BILL_BASE[base].tile}`;
const ladder = (...steps) => steps.map(([threshold_pct, rate]) => ({ threshold_pct, rate, rate_type: 'pct' }));
const october = ({ basis = 'showroom_share', kittyBill = billRule() } = {}) => ({ ...seed(),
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
/* The payout of a staff class (the Showroom Manager tab asks with staff_class); served only while set. */
let staffPayout = null;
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
let ready; let release; let waiting; let plannedRows = [{ main_category: 'pjws', tag_id: '00099', rate: 7, rate_type: 'pct' }];
let sessionUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] };
const draftKey = ['targets', 'incentive-draft', `${sessionUser.account_type}:${sessionUser.id}:${sessionUser.role}`, month];
/* What the API does with the two October-2026 keys of a save (owner 9-Oct-2026), so a payload it would refuse
   fails here too: a key left out means "unchanged" and is refused (422) where that would drop a saved choice,
   and only a Super admin may send a Kitty on bill rule other than the one in force (403).
   Owner 10-Oct-2026 (spec section 12.3), the rule's `base`: one it does not know is refused (400); a rule sent
   without it to a month whose rule is on MRP is a page from before the option and is refused for every role (422,
   before the 403), because it would put the month back on the final sale price; and the "did an admin change the
   rule" test reads a missing base as the final sale price on both sides. */
const sameBillRule = (sent, stored) => (sent == null || stored == null ? sent == null && stored == null
    : isDeepStrictEqual({ ...sent, base: baseOf(sent) }, { ...stored, base: baseOf(stored) }));
const refusedSave = (config) => {
    const shareSaved = Object.values(data.slabBasis || {}).includes('showroom_share');
    const notLoaded = { status: 422, json: { code: 'CONFIG_NOT_LOADED', message: 'Load the saved configuration before saving.' } };
    const sent = config.kittyBill;
    if ((config.slabBasis === undefined && shareSaved) || (sent === undefined && data.kittyBill != null)) return notLoaded;
    if (sent != null && 'base' in sent && !Object.hasOwn(BILL_BASE, sent.base)) {
        return { status: 400, json: { code: 'INVALID_TARGET_INPUT', message: 'Invalid target input.', details: [{ field: 'base' }] } };
    }
    if (sent != null && !('base' in sent) && data.kittyBill?.base === 'mrp_with_tax') return notLoaded;
    if (sessionUser.role !== 'super_admin' && sent !== undefined && !sameBillRule(sent, data.kittyBill ?? null)) {
        return { status: 403, json: { code: 'KITTY_BILL_SUPER_ADMIN_ONLY', message: 'Only a Super admin can change the Kitty on bill rule.' } };
    }
    return null;
};
/* The config after a save the API accepts. A Super admin's rule is stored complete, `base` included (one sent
   without it is on the final sale price); anyone else's save keeps the stored rule exactly, the key neither added
   nor dropped. */
const savedConfig = (config) => {
    const { kittyBill: sent, ...rest } = config;
    if (sessionUser.role !== 'super_admin' || sent === undefined) return { ...data, ...rest };
    return { ...data, ...rest, kittyBill: sent == null ? null : { ...sent, base: baseOf(sent) } };
};
const report = { fixtureOnly: true, checks: [], pageErrors: [], writes: [], targetWrites: [], blockedExternal: [], accessibility: [], octoberLayout: { problems: [], measured: [] },
    /* Owner 10-Oct-2026: the "Rule and amounts" card with "Bill value from" in it, field by field (see ruleCard below). */
    billValueLayout: { problems: [], measured: [] }, headTones: [], observations: [] };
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
        if (endpoint === '/targets/branches') return route.fulfill({ json: BRANCHES });
        /* The RSO tab asks with no staff_class; a staff tab names its class and gets that class's payout. */
        const served = endpoint === '/targets/incentive-payout' ? (address.searchParams.get('staff_class') ? staffPayout : payout) : null;
        if (served) return payoutFail ? route.fulfill({ status: 500, json: { message: 'Synthetic payout failure' } }) : route.fulfill({ json: served });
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
                return { text: part.textContent.trim(), needs: px(Math.max(...boxes.map((r) => r.right)) - Math.min(...boxes.map((r) => r.left))),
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
       Owner 10-Oct-2026: the caption names the bill value ("≥ 50% of final price"), so it is longer than it was. A
       narrow tile cuts a caption off with "…" on a desktop and lets it wrap on a phone. */
    const billTileDrawn = async () => {
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const found = (await measureStrip()).now.find((item) => item.label === 'Kitty on bill');
        const caption = found?.parts.find((part) => part.text.startsWith('≥'));
        return caption ? { tile: found.width, caption: caption.text, needs: caption.needs, has: caption.has, lines: caption.lines, cutOff: caption.needs > caption.has + 0.5 } : null;
    };
    /* ── Owner 10-Oct-2026 (spec section 12.4): "Bill value from", and the "Rule and amounts" card it joined. ── */
    const RULE_FIELDS = ['Rule', 'Min Kitty share %', 'Bill value from', 'Gold Plain bill ₹', 'Antique bill ₹', 'Diamond bill ₹', 'Others items'];
    /* The card on the owner's screen (three columns): the rows the specification names. */
    const OWNER_ROWS = [RULE_FIELDS.slice(0, 3), RULE_FIELDS.slice(3, 6), RULE_FIELDS.slice(6)];
    const baseSelect = () => billSection().getByRole('combobox', { name: 'Bill value from', exact: true });
    const baseShown = async () => (await baseSelect().locator('.ax-select-value').innerText()).trim();
    /* The help line a control is described by (a field's id is generated, so the line is found through its control). */
    const helpOf = async (control) => (await page.locator(`[id="${await control.getAttribute('aria-describedby')}"]`).innerText()).trim();
    /* Opens "Bill value from" and reads its options as listed: [label, whether it is the chosen one]. The list stays open. */
    const baseOptions = async () => {
        await baseSelect().click();
        const options = page.getByRole('listbox').getByRole('option');
        await options.first().waitFor();
        return options.evaluateAll((nodes) => nodes.map((node) => [node.textContent.trim(), node.getAttribute('aria-selected') === 'true']));
    };
    /* Picks one of them (opening the list unless it is open) and waits until the list is gone and the closed select shows it. */
    const pickBase = async (label) => {
        if (!(await page.getByRole('listbox').count())) await baseSelect().click();
        await page.getByRole('option', { name: label, exact: true }).click();
        await page.getByRole('listbox').waitFor({ state: 'detached' });
        assert.equal(await baseShown(), label, 'the closed select does not show the option that was picked');
    };
    /* "Rule and amounts" as text: the seven values of a rule, in the card's order. */
    const ruleText = (rule) => [['Rule', rule.enabled ? 'On' : 'Off'], ['Min Kitty share %', `${rule.min_share_pct}%`], ['Bill value from', BILL_BASE[baseOf(rule)].label],
        ['Gold Plain bill ₹', `₹${rule.amount_gold_plain}`], ['Antique bill ₹', `₹${rule.amount_antique}`], ['Diamond bill ₹', `₹${rule.amount_diamond}`],
        ['Others items', rule.others_as === 'gold_plain' ? 'Count as Gold Plain' : 'Not counted']];
    /* A rule that is On, wherever the section shows it as text: its sentence, its seven values and the summary tile,
       all three worded from the rule's base (a rule stored without one is on the final sale price). */
    const assertRuleWords = async (rule, at) => {
        const on = baseOf(rule);
        assert.equal(await billSentence(), billRuleSentence(rule.min_share_pct, on), `${at}: the rule sentence`);
        assert.deepEqual(await readValues(page.locator('#tgs-inc-bill-rule')), ruleText(rule), `${at}: the rule as text`);
        assert.deepEqual(await tile('Kitty on bill'), ['On', billTileCaption(rule.min_share_pct, on)], `${at}: the summary tile`);
    };
    /* The "Rule and amounts" card as it is drawn, field by field (the owner inspects this card by eye): each cell of
       its grid with its label, its control (in Edit) or its value (as text), the help or error line under it and,
       for a select, the room its closed value has and the width that value needs. `outside` lists any text of the
       card that is drawn past the card's edges. */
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
                note: note ? { text: words(note), ...box(note), ...drawn(note), cut: note.scrollWidth > note.clientWidth } : null,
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
    /* One measured state of that card; `mode` is 'edit' (fields) or 'text' (values). Every defect is logged and kept
       (asserted together at the end of the run, so one run lists them all) and the measured fields stay in the report.
       What is a defect:
         • the card does not show the seven fields in their order, in one grid, each under a visible one-line label;
         • the grid is not filled in order, cell after cell: its rows must be the seven names taken `columns` at a
           time. So "Bill value from" is an ordinary cell beside its neighbours (grid-column auto, as wide as the
           others) and never a row of its own; the fields are one column at 360; and at 1920, the owner's screen, the
           rows are the three the specification names;
         • the controls of one row differ in top or height (as text: the labels of a row, or its values, are not on
           one line), or one control starts lower in its cell than another, which is what a label on two lines or a
           line pushed in above a control does;
         • a help or error line is not under its own control, leaves its cell or is cut off;
         • the closed select cuts its value off (scrollWidth above clientWidth, or the text wider than its room);
         • the value of "Bill value from" as text takes more than one line;
         • anything of the card is drawn past the card, or the page scrolls sideways.
       With `record` false nothing is logged or kept: that is for the defects planted to check this code itself. */
    const ruleCardProblem = (state, problem) => { console.log(`layout (${state}): ${problem}`); report.billValueLayout.problems.push(`${state}: ${problem}`); };
    const ruleCard = async (state, mode, { record = true } = {}) => {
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
        for (let from = 0; columns > 0 && from < RULE_FIELDS.length; from += columns) inOrder.push(RULE_FIELDS.slice(from, from + columns));
        if (found.grids !== 1) problems.push(`the fields are in ${found.grids} grids, not in one`);
        if (!isDeepStrictEqual(names, RULE_FIELDS)) problems.push(`the card shows ${JSON.stringify(names)}, not the seven fields in their order`);
        if (!isDeepStrictEqual(rowNames, inOrder)) problems.push(`in ${columns} column(s) the rows read ${said(rowNames)}, not ${said(inOrder)}`);
        if (found.viewport <= 360 && columns !== 1) problems.push(`at ${found.viewport}px the fields are in ${columns} columns, not stacked in one`);
        if (found.viewport >= 1920 && !isDeepStrictEqual(rowNames, OWNER_ROWS)) problems.push(`at ${found.viewport}px the rows read ${said(rowNames)}, not ${said(OWNER_ROWS)}`);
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
            if (cell.note) {
                if (cell.note.top < cell.control.bottom - TOL) problems.push(`${at}: the line "${cell.note.text}" is not under its control (line from ${cell.note.top}, control to ${cell.control.bottom})`);
                if (cell.note.left < cell.cell.left - TOL || cell.note.right > cell.cell.right + TOL) problems.push(`${at}: the line "${cell.note.text}" leaves its cell (${cell.note.left}..${cell.note.right} of ${cell.cell.left}..${cell.cell.right})`);
                if (cell.note.cut) problems.push(`${at}: the line "${cell.note.text}" is cut off`);
            }
            if (cell.select && (cell.select.scrollWidth > cell.select.clientWidth || cell.select.textWidth > cell.select.room + 0.5)) {
                problems.push(`${at}: the closed select cuts "${cell.select.text}" off (it needs ${cell.select.textWidth}px and has ${cell.select.room}px; scrollWidth ${cell.select.scrollWidth}, clientWidth ${cell.select.clientWidth})`);
            }
        }
        const measured = found.cells.filter((cell) => cell.control);
        for (const row of rows.map((cells) => cells.filter((cell) => cell.control)).filter((cells) => cells.length > 1)) {
            const tops = spread(row.map((cell) => cell.control.top));
            const heights = spread(row.map((cell) => cell.control.height));
            const labels = spread(row.filter((cell) => cell.label).map((cell) => cell.label.top));
            const line = row.map((cell) => `${cell.name} @${cell.control.top} h${cell.control.height}`).join(' | ');
            if (mode === 'edit' && (tops > TOL || heights > TOL)) problems.push(`controls on one row differ (top spread ${tops}px, height spread ${heights}px): ${line}`);
            if (mode === 'text' && (tops > TOL || labels > TOL)) problems.push(`figures on one row differ (label top spread ${labels}px, value top spread ${tops}px): ${line}`);
        }
        const drops = measured.map((cell) => px(cell.control.top - cell.cell.top));
        if (spread(drops) > TOL) problems.push(`the ${what}s do not start at one distance below the top of their cells: ${measured.map((cell, index) => `${cell.name} ${drops[index]}px`).join(' | ')}`);
        if (spread(found.cells.map((cell) => cell.cell.width)) > TOL) problems.push(`the cells are not one column wide each: ${found.cells.map((cell) => `${cell.name} ${cell.cell.width}px`).join(' | ')}`);
        const valueFrom = found.cells.find((cell) => cell.name === 'Bill value from');
        if (valueFrom) {
            const row = rows.find((cells) => cells.includes(valueFrom));
            if (columns > 1 && row.length < 2) problems.push(`"Bill value from" has a row to itself in a grid of ${columns} columns`);
            if (mode === 'edit') {
                if (valueFrom.kind !== 'select') problems.push('"Bill value from" is not a select');
                if (valueFrom.note?.text !== BILL_BASE_HELP) problems.push(`"Bill value from": the help line reads ${JSON.stringify(valueFrom.note?.text ?? null)}`);
            } else if (valueFrom.control && valueFrom.control.lines !== 1) problems.push(`"Bill value from": the value "${valueFrom.control.text}" takes ${valueFrom.control.lines} lines`);
        }
        for (const text of found.outside) problems.push(`text runs past the card: ${text}`);
        if (found.grid && (found.grid.left < found.card.left - TOL || found.grid.right > found.card.right + TOL)) problems.push(`the fields run past the card (${found.grid.left}..${found.grid.right} of ${found.card.left}..${found.card.right})`);
        if (found.scroll.card[0] > found.scroll.card[1]) problems.push(`the card holds more than its width (scrollWidth ${found.scroll.card[0]}, clientWidth ${found.scroll.card[1]})`);
        if (found.scroll.page[0] > found.scroll.page[1]) problems.push('the page scrolls sideways');
        if (record) {
            report.billValueLayout.measured.push({ state, mode, viewport: found.viewport, columns, rows: rowNames, card: found.card, grid: found.grid, template: found.template, scroll: found.scroll, fields: found.cells });
            for (const problem of problems) ruleCardProblem(state, problem);
            /* Measured, not a defect by any rule of this round: a help line that takes more than one line makes its row
               taller (the controls of the row stay on one line, which is checked above). */
            for (const cell of found.cells.filter((item) => item.note && item.note.lines > 1)) {
                report.observations.push({ what: `A help line takes ${cell.note.lines} lines`, state, field: cell.name, text: cell.note.text, cellWidth: cell.cell.width, lineBoxHeight: cell.note.height });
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
       Owner 10-Oct-2026: the card has a seventh field, "Bill value from", right after "Min Kitty share %", and the
       pre-fill of a month with no rule is on the MRP with tax. It lists MRP first, then the final price. */
    await edit().click();
    assert.deepEqual(await page.locator('#tgs-inc-bill-rule .ax-field-label').allInnerTexts(), RULE_FIELDS);
    assert.equal((await billSection().getByRole('combobox', { name: 'Rule', exact: true }).innerText()).trim(), 'Off');
    for (const [id, value] of [['inc-bill-share', '50'], ['inc-bill-amount-gold_plain', '25'], ['inc-bill-amount-antique', '50'], ['inc-bill-amount-diamond', '100']]) {
        assert.equal(await page.locator(`#${id}`).inputValue(), value, `pre-filled ${id}`);
    }
    assert.equal(await baseShown(), 'MRP with tax', 'the pre-fill of a month with no rule is not on the MRP with tax');
    assert.equal(await helpOf(baseSelect()), BILL_BASE_HELP);
    assert.deepEqual(await baseOptions(), [['MRP with tax', true], ['Final price with tax', false]]);
    await pickBase('MRP with tax');
    assert.equal(await page.locator('#tgs-inc-bill-rule').getByText('Edited · not saved', { exact: true }).count(), 0, 'picking the option that is already chosen marks the card edited');
    assert.equal((await billSection().getByRole('combobox', { name: 'Others items', exact: true }).innerText()).trim(), 'Not counted');
    assert.equal((await page.locator('#inc-bill-share-help').innerText()).trim(), 'SLS + Draw discount ÷ bill value');
    assert.equal((await page.locator('#inc-bill-amount-gold_plain-help').innerText()).trim(), 'Also any other bill');
    assert.deepEqual(await mixRows(), mixText(billRule()));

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
       The rule is made from the pre-fill, so it is saved on the MRP with tax (owner 10-Oct-2026). */
    await choose('Rule', 'On'); await page.locator('#inc-bill-amount-diamond').fill('150');
    await choose('Gold Plain + Diamond paid as', 'Diamond · ₹150');
    const savedRule = billRule({ amount_diamond: 150, mix: { ...BILL_MIX, 'gold_plain+diamond': 'diamond' }, base: 'mrp_with_tax' });
    assert.deepEqual(await mixRows(), mixText(savedRule));
    /* A blank "Min Kitty share %" (or 0, which would pay every bill with any Kitty) blocks the save and takes focus. */
    for (const [typed, message] of [['', 'Enter a number.'], ['0', 'Enter more than 0.']]) {
        const before = saves();
        await page.locator('#inc-bill-share').fill(typed); await save().click();
        await page.locator('#inc-bill-share-error').waitFor();
        await page.waitForFunction(() => document.activeElement?.id === 'inc-bill-share');
        assert.equal((await page.locator('#inc-bill-share-error').innerText()).trim(), message);
        assert.equal(saves(), before, `a share of "${typed}" was sent to the API`);
    }
    await page.locator('#inc-bill-share').fill('50'); await save().click(); await edit().waitFor();
    assert.deepEqual(lastSave.config.slabBasis, { diamond: 'showroom_share', antique: 'own_target' });
    assert.deepEqual(lastSave.config.kittyBill, savedRule, 'the PUT body must carry the complete rule, numbers as numbers, with the base the screen showed');
    assert.equal(lastSave.config.kittyBill.base, 'mrp_with_tax');

    /* Read mode: the choice and the saved rule as text, with no field left in the section. The rule is on the MRP:
       its sentence, its "Bill value from" and the tile's caption say so (the words of spec section 12.4). */
    assert.equal(await thresholdHeader('diamond'), '≥ Showroom share');
    assert.equal(await slabCard('diamond').locator('tbody td[data-label="≥ Showroom share"]').count(), 5);
    assert.deepEqual(await readValues(slabCard('diamond')), [['Slab picked by', 'Showroom share %']]);
    assert.equal(await thresholdHeader('antique'), '≥ Achievement');
    assert.deepEqual(await readValues(slabCard('antique')), [['Slab picked by', "RSO's own target %"]]);
    assert.equal(await billSection().locator('input, select, textarea, [role="combobox"]').count(), 0, 'read mode keeps a field in the Kitty on bill section');
    assert.equal(await billSentence(), "A bill earns a flat amount when Kitty (SLS + Draw discount) is 50% or more of the bill's MRP (with tax).");
    assert.deepEqual(await readValues(page.locator('#tgs-inc-bill-rule')),
        [['Rule', 'On'], ['Min Kitty share %', '50%'], ['Bill value from', 'MRP with tax'], ['Gold Plain bill ₹', '₹25'], ['Antique bill ₹', '₹50'], ['Diamond bill ₹', '₹150'], ['Others items', 'Not counted']]);
    assert.deepEqual(await mixRows(), mixText(savedRule));
    assert.deepEqual(await tile('Kitty on bill'), ['On', '≥ 50% of MRP']);
    const billHelp = (await billSection().locator('details.rso-incentive-help').textContent()).replace(/\s+/g, ' ');
    assert.match(billHelp, /How Kitty on bill works/); assert.match(billHelp, /₹1,00,000 bill needs ₹50,000 of Kitty, so ₹61,000 qualifies and ₹6,000 does not/);
    assert.match(billHelp, /scaled by the scorecard payout %/);
    /* Owner 10-Oct-2026 (spec section 12.4): the help names the two report columns, once each, and explains the option
       with the owner's draw bill. Its ₹ figures: half of an MRP of ₹80,336 is ₹40,168, half of ₹10,336 is ₹5,168. */
    assert.ok(billHelp.includes('MRP with tax is the report column MRPWITHTAX; the final sale price with tax is FINALSALEPRICEWITHTAX.'), `the help does not name the two report columns: ${billHelp}`);
    for (const column of ['MRPWITHTAX', 'FINALSALEPRICEWITHTAX']) assert.equal(billHelp.split(column).length - 1, 1, `the help names the report column ${column} ${billHelp.split(column).length - 1} times, not once`);
    for (const fact of [/MRP ₹80,336, final sale price ₹10,336, Draw discount ₹70,000/, /On MRP the Kitty share is 87% and the bill needs ₹40,168 of Kitty/,
        /On the final sale price it is 677% and the bill needs only ₹5,168/, /a discount of one third of the MRP already passes 50%/,
        /A ₹3,150 SLS discount on an ₹80,061 bill qualifies on neither/]) {
        assert.match(billHelp, fact, 'the help does not explain "Bill value from" with the owner\'s draw bill');
    }
    /* The column names are in the help only: with one in an option's label the closed select cut it off on a phone. */
    assert.equal(/MRPWITHTAX|FINALSALEPRICEWITHTAX/.test(await page.locator('#tgs-inc-bill-rule').innerText()), false, 'a report column name is on the "Rule and amounts" card');
    /* Second round (owner 9-Oct-2026): the amount is shared equally between the RSOs on the bill; it no longer goes to the one who sold the most. */
    assert.match(billHelp, /shared equally between the RSOs who sold on that bill: when two RSOs sold on a bill that earns ₹25, each gets ₹12\.50/);
    assert.match(billHelp, /People on the bill who are not RSOs are not counted/);
    assert.equal(/sold the most/.test(billHelp), false, 'the help still says the amount goes to the RSO who sold the most');

    /* Switching a saved rule Off stores it Off, complete: it does not clear it. */
    await edit().click(); await choose('Rule', 'Off'); await save().click(); await edit().waitFor();
    assert.deepEqual(lastSave.config.kittyBill, { ...savedRule, enabled: false });
    assert.equal(await billSentence(), 'Off — no per-bill Kitty incentive this month.');
    assert.deepEqual(await tile('Kitty on bill'), ['Off', null]);
    await checkAccessibility(page, 'rso incentive rule switched Off 1440', report.accessibility);
    report.checks.push({ tagNumberWording: 'pass', oldMonthSavedUnchanged: 'pass', billPrefillSwitchedOff: 'pass', slabPickedByNamesFollow: 'pass', kittyAndCollectionHaveNoChoice: 'pass',
        blankOrZeroShareBlocksSave: 'pass', putCarriesBasisAndCompleteRule: 'pass', readModeShowsSavedRule: 'pass', summaryTileOn: 'pass', ruleOffIsStoredNotCleared: 'pass', billHelpSaysSharedEqually: 'pass',
        billPrefillIsOnMrp: 'pass', billHelpNamesReportColumnsOnce: 'pass', billHelpExplainsWithDrawBill: 'pass' });

    /* ── Owner 10-Oct-2026 (spec section 12): "Bill value from" on rules that are already stored, as a Super admin.
       A rule the released code stored has no base. It is on the final sale price and must read so: "Final price
       with tax", the final-price sentence and the final-price caption on the tile. In Edit the select lists the MRP
       first. Choosing it changes the words that are on screen while editing (the tile's caption: the rule sentence
       is text, and is read again after the save) and marks that card edited; the save carries the complete rule
       with base 'mrp_with_tax', and the section then reads on MRP. Choosing the final price again is saved the same
       way, by name. ── */
    data = october(); await page.goto(url); await edit().waitFor();
    assert.equal('base' in data.kittyBill, false, 'this must be a rule as the released code stored it: without a base');
    await assertRuleWords(billRule(), 'a rule stored without a base, read');
    await edit().click(); await save().waitFor();
    assert.equal(await baseShown(), 'Final price with tax', 'a rule stored without a base does not open on the final price');
    assert.equal(await helpOf(baseSelect()), BILL_BASE_HELP);
    assert.deepEqual(await tile('Kitty on bill'), ['On', '≥ 50% of final price']);
    assert.deepEqual(await baseOptions(), [['MRP with tax', false], ['Final price with tax', true]], 'the options of "Bill value from", in the order of the specification');
    await pickBase('MRP with tax');
    assert.deepEqual(await tile('Kitty on bill'), ['On', '≥ 50% of MRP'], 'the tile does not follow the choice while editing');
    assert.equal(await page.locator('#tgs-inc-bill-rule').getByText('Edited · not saved', { exact: true }).count(), 1, 'choosing the other bill value does not mark "Rule and amounts" edited');
    assert.equal(await page.locator('#tgs-inc-bill-mix').getByText('Edited · not saved', { exact: true }).count(), 0, 'choosing a bill value marks the rate table edited');
    const savesBeforeBase = saves();
    await save().click(); await edit().waitFor();
    assert.equal(saves(), savesBeforeBase + 1);
    assert.deepEqual(lastSave.config.kittyBill, billRule({ base: 'mrp_with_tax' }), 'the PUT body must carry the complete rule with base mrp_with_tax');
    assert.deepEqual(lastSave.config.slabBasis, { diamond: 'showroom_share', antique: 'showroom_share' });
    await assertRuleWords(billRule({ base: 'mrp_with_tax' }), 'after choosing MRP and saving');
    assert.deepEqual(await mixRows(), mixText(billRule()));
    await edit().click(); await save().waitFor();
    assert.equal(await baseShown(), 'MRP with tax');
    assert.deepEqual(await baseOptions(), [['MRP with tax', true], ['Final price with tax', false]]);
    await pickBase('Final price with tax');
    assert.deepEqual(await tile('Kitty on bill'), ['On', '≥ 50% of final price']);
    await save().click(); await edit().waitFor();
    assert.deepEqual(lastSave.config.kittyBill, billRule({ base: 'final_price_with_tax' }), 'the final sale price must be saved by name');
    await assertRuleWords(billRule({ base: 'final_price_with_tax' }), 'after choosing the final price and saving');
    /* A release must not move a saved month. Saving anything else on a month whose rule has no base sends that rule
       back on the final sale price (the API then writes the key), never on the MRP the pre-fill carries. */
    data = october(); await page.goto(url); await edit().click(); await save().waitFor();
    await page.locator('#inc-negative-cut').fill('14'); await save().click(); await edit().waitFor();
    assert.deepEqual(lastSave.config.kittyBill, billRule({ base: 'final_price_with_tax' }), 'another change moved a rule stored without a base off the final sale price');
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 14);
    await assertRuleWords(billRule(), 'a rule stored without a base, after another change was saved');
    /* A rule stored on MRP opens on the MRP words, in read mode and in Edit, and a save of anything else returns it
       on MRP. */
    data = october({ kittyBill: billRule({ base: 'mrp_with_tax' }) }); await page.goto(url); await edit().waitFor();
    await assertRuleWords(billRule({ base: 'mrp_with_tax' }), 'a rule stored on MRP, read');
    await edit().click(); await save().waitFor();
    assert.equal(await baseShown(), 'MRP with tax', 'a rule stored on MRP does not open on MRP');
    assert.deepEqual(await tile('Kitty on bill'), ['On', '≥ 50% of MRP']);
    await page.locator('#inc-negative-cut').fill('15'); await save().click(); await edit().waitFor();
    assert.deepEqual(lastSave.config.kittyBill, billRule({ base: 'mrp_with_tax' }), 'another change moved a rule stored on MRP');
    await assertRuleWords(billRule({ base: 'mrp_with_tax' }), 'a rule stored on MRP, after another change was saved');
    /* A rule with no share (the API stores none; a row written by hand could hold one): the sentence still says
       which bill value the missing share would be a share of. */
    for (const on of ['mrp_with_tax', 'final_price_with_tax']) {
        data = october({ kittyBill: billRule({ min_share_pct: null, base: on }) }); await page.goto(url); await edit().waitFor();
        assert.equal(await billSentence(), billShareNotSet(on), `${on}: the sentence of a rule with no share`);
    }
    /* The tile's caption is as long as the share it names. On the final sale price a share of five characters
       ("33.33") gives the longest caption this tile shows. It must be whole on the owner's screen (1920) and on a
       phone (360, where a caption may wrap). At 1440 and 1280 the tile is narrower, and what it does with this
       caption there is measured, not asserted: no rule of section 12 covers it, and on 10-Oct-2026 it was cut off
       with "…" (113.2px in 108.9px), which is in the report's observations for the lead. Once that is corrected,
       strip() in this state is the check that keeps it so. */
    data = october({ kittyBill: billRule({ min_share_pct: 33.33 }) }); await page.goto(url); await edit().waitFor();
    assert.deepEqual(await tile('Kitty on bill'), ['On', '≥ 33.33% of final price']);
    const longCaption = [];
    for (const width of [1440, 1280, 1920, 360]) { await page.setViewportSize({ width, height: 900 }); longCaption.push({ viewport: width, ...(await billTileDrawn()) }); }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator('.tgs-summary').screenshot({ path: path.join(output, 'rso-incentive-tile-long-share-1440.png'), animations: 'disabled' });
    report.observations.push({ what: 'The "Kitty on bill" tile with a share of five characters on the final sale price', screenshot: 'rso-incentive-tile-long-share-1440.png', measured: longCaption });
    for (const drawn of longCaption.filter((item) => [1920, 360].includes(item.viewport))) {
        assert.equal(drawn.cutOff, false, `the "Kitty on bill" tile cuts "${drawn.caption}" off at ${drawn.viewport}px: ${JSON.stringify(drawn)}`);
    }
    report.checks.push({ storedRuleWithoutBaseReadsFinalPrice: 'pass', baseOptionsMrpFirst: 'pass', choosingMrpChangesTheWords: 'pass', putCarriesBase: ['mrp_with_tax', 'final_price_with_tax'],
        anotherChangeKeepsTheStoredBase: 'pass', storedRuleOnMrpOpensOnMrp: 'pass', ruleWithoutShareNamesItsBase: 'pass' });

    /* ── The same options on the owner's full October plan, measured (the owner reads these by eye): read mode,
       edit mode, and edit mode with an error line under one field, at 360 / 390 / 768 / 1440. ── */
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
        await page.locator('#inc-bill-share').fill(''); await save().click(); await page.locator('#inc-bill-share-error').waitFor();
        await layout(`October plan, editing with an error ${width}`);
        await discard();
    }
    /* The summary strip alone at the rest of the width ladder (a resize of the read page, no reload). */
    for (const width of [430, 1024, 1280, 1920]) { await page.setViewportSize({ width, height: 900 }); await strip(`summary strip ${width}`); }
    await page.setViewportSize({ width: 1440, height: 900 });
    /* Antique follows its own choice the same way; and the probe is itself checked once: three defects are put on
       the open page (a stylesheet in the browser, never the product) and each one must be named: a control 4px
       below its neighbour, a label that wraps, and a rate table wider than its card. */
    await edit().click(); await save().waitFor();
    assert.equal(await thresholdHeader('antique'), '≥ Showroom share %');
    assert.equal((await slabCard('antique').locator('.ax-field-help').innerText()).trim(), "Showroom's Antique sale ÷ showroom's total sale. Paid on the RSO's own Antique sale.");
    await page.addStyleTag({ content: '#inc-bill-share { margin-top: 4px } #tgs-inc-slab-diamond .ax-field-label { white-space: normal !important; max-width: 2.5rem } #tgs-inc-bill-mix table { width: 120% !important }' });
    const planted = (await probe()).problems.join('\n');
    for (const named of [/#tgs-inc-bill-rule fields: controls on one row differ \(top spread 4px, height spread 0px\)/, /#tgs-inc-slab-diamond: the label "Slab picked by" takes \d+ line/, /"Which rate a bill gets": the table spans/]) {
        assert.match(planted, named, 'the layout probe missed a planted defect');
    }
    report.checks.push({ octoberPlanLayout: 'measured', widths: [360, 390, 768, 1440], states: ['read', 'editing', 'editing with an error'], probeNamesPlantedDefects: 'pass' });

    /* ── Owner 10-Oct-2026 (spec section 12.4): the "Rule and amounts" card holds seven fields now, and the owner
       inspects it. Measured field by field at 1920 (the owner's screen: three columns), 1440, 768, 390 and 360, and
       at the other three widths of the ladder (1280, 1024, 430), because neither option may be cut off "at any
       width from 360 px up" and the cells are narrowest at 1024: as text; in Edit with the stored "Final price with
       tax" in the closed select (the longer of the two labels); and in Edit with "MRP with tax" chosen. What counts
       as a defect is listed above ruleCard. As text the seven values must keep the grid the fields have at that
       width: the same columns and the same rows. ── */
    const RULE_CARD_WIDTHS = [1920, 1440, 1280, 1024, 768, 430, 390, 360];
    for (const width of RULE_CARD_WIDTHS) {
        data = october(); await page.setViewportSize({ width, height: 900 }); await page.goto(url); await edit().waitFor();
        await page.locator('#tgs-inc-bill-mix').waitFor();
        assert.deepEqual(await readValues(page.locator('#tgs-inc-bill-rule')), ruleText(billRule()), `as text ${width}: the seven values of the rule`);
        const asText = await ruleCard(`Rule and amounts as text ${width}`, 'text');
        if ([1920, 1440].includes(width)) await shots('rso-incentive-rule-card', { [`-read-${width}`]: '#tgs-inc-bill-rule' }, { whole: false });
        await edit().click(); await save().waitFor();
        assert.equal(await baseShown(), 'Final price with tax');
        const editing = await ruleCard(`Rule and amounts in Edit ${width}, Final price with tax`, 'edit');
        if (asText.columns !== editing.columns || !isDeepStrictEqual(asText.rows, editing.rows)) {
            ruleCardProblem(`Rule and amounts as text ${width}`, `the seven values do not keep the grid of the fields: ${asText.columns} column(s) as text, ${editing.columns} in Edit`);
        }
        if ([1920, 1440, 1024, 360].includes(width)) await shots('rso-incentive-rule-card', { [`-edit-${width}`]: '#tgs-inc-bill-rule' }, { whole: false });
        if (width === 1920) await checkAccessibility(page, 'rso incentive October plan editing 1920', report.accessibility);
        await pickBase('MRP with tax');
        const onMrpChosen = await ruleCard(`Rule and amounts in Edit ${width}, MRP with tax`, 'edit');
        if (width === 1920) {
            /* The measuring code is itself checked once, as the other probes are: defects are put on the open page (a
               stylesheet in the browser, never the product) and each one must be named. First the field across the
               whole row, which is how the screen was first built; then its control 4px below its neighbours, its
               closed value with too little room, and its label hidden. */
            const third = '#tgs-inc-bill-rule .tgs-fields > :nth-child(3)';
            const planted = async (content) => {
                const sheet = await page.addStyleTag({ content });
                const named = (await ruleCard('a planted defect', 'edit', { record: false })).problems.join('\n');
                await sheet.evaluate((node) => node.remove());
                return named;
            };
            const across = await planted(`${third} { grid-column: 1 / -1 }`);
            for (const named of [/"Bill value from" is placed across the grid \(grid-column 1 \/ -1\)/, /"Bill value from" has a row to itself in a grid of 3 columns/,
                /at 1920px the rows read \[Rule \| Min Kitty share %\] \[Bill value from\] /]) {
                assert.match(across, named, 'the "Rule and amounts" probe missed the field planted across its row');
            }
            const moved = await planted(`${third} .ax-select-control { margin-top: 4px } ${third} .ax-select-value { max-width: 3rem } ${third} > .ax-field-label { visibility: hidden }`);
            for (const named of [/controls on one row differ \(top spread 4px, height spread 0px\)/, /"Bill value from": the closed select cuts "MRP with tax" off/, /"Bill value from": the field has no visible label/]) {
                assert.match(moved, named, 'the "Rule and amounts" probe missed a planted defect');
            }
            assert.deepEqual((await ruleCard('after the planted defects', 'edit', { record: false })).problems, onMrpChosen.problems, 'a planted defect was left on the page');
        }
        await discard();
    }
    report.checks.push({ ruleAndAmountsCard: 'measured', widths: RULE_CARD_WIDTHS, states: ['as text', 'Edit with Final price with tax', 'Edit with MRP with tax'],
        billValueFromIsOneCell: 'measured', closedSelectShowsBothLabelsWhole: 'measured', ruleCardProbeNamesPlantedDefects: 'pass' });

    /* ── Owner 9-Oct-2026 (spec section 6): only a Super admin changes "Kitty on bill". For an admin the section
       stays text while the rest of the page is edited, a month with no rule says so (never "Off", no pre-fill),
       and his save returns the rule exactly as it was loaded: null stays null, a rule comes back untouched.
       The mock answers 403 to any other rule from an admin, as the API does. ── */
    const superPage = page; const superUser = sessionUser;
    sessionUser = { id: 999998, role: 'admin', account_type: 'admin', full_name: 'Synthetic Admin', branch_ids: [] };
    const adminContext = await browser.newContext();
    await adminContext.addInitScript(seedSession, sessionUser); await adminContext.route('**/*', answer);
    page = await adminContext.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    const billFields = () => billSection().locator('input, select, textarea, [role="combobox"]').count();
    const superOnly = () => billSection().getByText('Only a Super admin can change this section.', { exact: true });
    data = october({ kittyBill: null }); await page.goto(url); await edit().waitFor();
    for (const phase of ['read', 'editing']) {
        if (phase === 'editing') { await edit().click(); await save().waitFor(); assert.equal(await superOnly().isVisible(), true, 'the Super admin note while editing'); }
        assert.equal(await billSentence(), 'Not set up. A Super admin sets this rule.', phase);
        assert.deepEqual(await tile('Kitty on bill'), ['Not set', null], phase);
        assert.equal(await page.locator('#tgs-inc-bill-mix').count(), 0, `${phase}: a rate table without a rule`);
        assert.equal(await billFields(), 0, `${phase}: a field in the Kitty on bill section`);
    }
    /* The rest of the page is the admin's to edit. */
    assert.equal(await page.locator('#inc-negative-cut').isEditable(), true);
    assert.equal(await page.getByRole('combobox', { name: 'Diamond (% of sale) slab picked by', exact: true }).isEnabled(), true);
    await page.locator('#inc-negative-cut').fill('11'); await save().click(); await edit().waitFor();
    assert.equal(lastSave.config.kittyBill, null, 'an admin saving a month with no rule must send kittyBill null');
    assert.deepEqual(lastSave.config.slabBasis, { diamond: 'showroom_share', antique: 'showroom_share' });
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 11, 'the admin\'s own change was not saved');
    /* A month with a rule: its figures and its table as text while the admin edits. Owner 10-Oct-2026: "Bill value
       from" is one of those figures, read-only with the rest of the section. This rule was stored without a base, so
       it reads "Final price with tax" and its sentence and the tile name the final sale price. The card is measured
       as text too (ruleCard), and the tile with this longer caption (strip). */
    const loadedRule = billRule({ min_share_pct: 62.5, amount_gold_plain: 30, amount_antique: 60, amount_diamond: 120, mix: { ...BILL_MIX, 'diamond+antique': 'antique' }, others_as: 'gold_plain' });
    for (const width of [360, 1440]) {
        data = october({ kittyBill: loadedRule }); await page.setViewportSize({ width, height: 900 }); await page.goto(url);
        await edit().click(); await save().waitFor();
        assert.equal(await superOnly().isVisible(), true, `admin ${width}: the Super admin note`);
        assert.equal(await billFields(), 0, `admin ${width}: a field in the Kitty on bill section`);
        assert.equal(await billSentence(), "A bill earns a flat amount when Kitty (SLS + Draw discount) is 62.5% or more of the bill's final sale price (with tax).");
        assert.deepEqual(await readValues(page.locator('#tgs-inc-bill-rule')),
            [['Rule', 'On'], ['Min Kitty share %', '62.5%'], ['Bill value from', 'Final price with tax'], ['Gold Plain bill ₹', '₹30'], ['Antique bill ₹', '₹60'], ['Diamond bill ₹', '₹120'], ['Others items', 'Count as Gold Plain']]);
        assert.deepEqual(await mixRows(), mixText(loadedRule));
        assert.deepEqual(await tile('Kitty on bill'), ['On', '≥ 62.5% of final price']);
        await layout(`admin, Kitty on bill as text while editing ${width}`);
        await ruleCard(`admin, Rule and amounts as text while editing ${width}`, 'text');
        await strip(`summary strip, admin, 62.5% of final price ${width}`);
        /* Measured, not a defect: a phone lets this caption wrap (it is cut off nowhere, which strip checks). */
        const drawnTile = await billTileDrawn();
        if (drawnTile?.lines > 1) report.observations.push({ what: `The caption of the "Kitty on bill" tile takes ${drawnTile.lines} lines`, state: `admin ${width}`, ...drawnTile });
        await checkAccessibility(page, `rso incentive admin editing ${width}`, report.accessibility);
        if (width === 1440) await shots('rso-incentive-admin-editing-1440', { '-bill': '#tgx-inc-bill' });
    }
    await page.locator('#inc-slab-diamond-0-rate').fill('0.3'); await save().click(); await edit().waitFor();
    assert.deepEqual(lastSave.config.kittyBill, loadedRule, 'an admin\'s save must return the rule exactly as it was loaded');
    assert.equal('base' in lastSave.config.kittyBill, false, 'an admin\'s save added a base to a rule that was stored without one');
    assert.equal(Number(data.slabs.diamond[0].rate), 0.3, 'the admin\'s own change was not saved');
    /* Owner 10-Oct-2026: the base is part of the rule, so it is the Super admin's too. A rule stored on MRP reads on
       MRP for an admin, as text while he edits the rest, and his save returns it exactly as loaded, base included. */
    const ruleOnMrp = billRule({ base: 'mrp_with_tax' });
    data = october({ kittyBill: ruleOnMrp }); await page.goto(url); await edit().waitFor();
    await assertRuleWords(ruleOnMrp, 'admin, a rule stored on MRP, read');
    await edit().click(); await save().waitFor();
    assert.equal(await superOnly().isVisible(), true, 'admin, a rule stored on MRP: the Super admin note');
    assert.equal(await billFields(), 0, 'admin, a rule stored on MRP: a field in the Kitty on bill section');
    await assertRuleWords(ruleOnMrp, 'admin, a rule stored on MRP, while editing');
    await page.locator('#inc-negative-cut').fill('13'); await save().click(); await edit().waitFor();
    assert.deepEqual(lastSave.config.kittyBill, ruleOnMrp, 'an admin\'s save must return a rule on MRP exactly as it was loaded');
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 13, 'the admin\'s own change was not saved');
    await assertRuleWords(ruleOnMrp, 'admin, a rule stored on MRP, after his save');
    await adminContext.close(); page = superPage; sessionUser = superUser;
    report.checks.push({ adminSectionReadOnlyWhileEditing: 'pass', adminNoRuleReadsNotSetUp: 'pass', adminSaveSendsNull: 'pass', adminSaveReturnsRuleUntouched: 'pass', adminRestOfPageEditable: 'pass',
        adminSeesBillValueFromAsText: ['Final price with tax', 'MRP with tax'], adminSaveKeepsRuleWithoutBase: 'pass', adminSaveKeepsRuleOnMrp: 'pass' });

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
               shared with other RSOs), under the note of a month whose plan is not saved. */
            { label: 'October plan', open: async (phone) => {
                mode = 'success'; data = october(); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).waitFor(); await phone.locator('#tgs-inc-bill-mix').waitFor();
            } },
            { label: 'October plan editing', open: async (phone) => {
                mode = 'success'; data = october(); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).click();
                await phone.getByRole('button', { name: 'Save incentive', exact: true }).waitFor();
            } },
            { label: 'payout bill-wise list', open: async (phone) => {
                payout = { ...octoberPayout(), plan_source: 'last_month' }; await phone.goto(payoutUrl);
                const opened = await openRow('QA-1', phone);
                await opened.getByRole('button', { name: 'Bill-wise list', exact: true }).click();
                await opened.getByText('+ 2 more bills', { exact: true }).waitFor();
            } },
            /* Owner 10-Oct-2026: the same list for a month on the MRP with tax ("MRP ₹… · Kitty ₹… (…%)" on each bill).
               The "October plan" states above already hold "Bill value from", as text and as a select on a touch screen. */
            { label: 'payout bill-wise list on MRP', open: async (phone) => {
                payout = mrpPayout(); await phone.goto(payoutUrl);
                const opened = await openRow('QA-1', phone);
                await opened.getByRole('button', { name: 'Bill-wise list', exact: true }).click();
                await opened.getByText(`Bill 3005 · QA1 · 9 ${monthShort}`, { exact: true }).waitFor();
            } },
        ],
    });
    payout = null;
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    /* Every layout defect the October-2026 measurements logged above, in one list. */
    assert.deepEqual(report.octoberLayout.problems, [], 'layout of the October-2026 controls');
    /* And every defect measured in the "Rule and amounts" card (owner 10-Oct-2026). */
    assert.deepEqual(report.billValueLayout.problems, [], 'layout of the "Rule and amounts" card with "Bill value from"');
    assert.deepEqual(report.pageErrors, []);
} catch (error) {
    report.failure = error.message;
    if (page) { report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable'); report.overflow = await page.evaluate(() => [...document.querySelectorAll('#main-content *')].filter((element) => element.getBoundingClientRect().right > innerWidth + 1).slice(0, 15).map((element) => ({ tag: element.tagName, className: element.className, right: element.getBoundingClientRect().right }))); await page.screenshot({ path: path.join(output, 'rso-incentive-failure.png') }).catch(() => {}); }
    throw error;
} finally { release?.(); await clockPage?.close().catch(() => {}); await fs.writeFile(path.join(output, 'rso-incentive-browser.json'), JSON.stringify(report, null, 2)); await browser.close(); }
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors }, null, 2));
