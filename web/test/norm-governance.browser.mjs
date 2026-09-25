/* Norm governance browser fixture (W9-04): OQ-12 proposals and approvals,
   product deactivation, the whole-layout save with its remap preview, the
   interim completeness label and grid-seeded capacity. Every /api call is
   answered here with synthetic data; every other origin is blocked, and the
   only write that is not recorded and asserted is the realtime ticket POST —
   any unexpected write fails the run.

     SUNAAR_QA_BASE=http://127.0.0.1:5420 node web/test/norm-governance.browser.mjs
   Evidence (screenshots and norm-governance-browser.json) goes to
   SUNAAR_QA_EVIDENCE_DIR, or to the canonical evidence folder when it is unset. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { DIALOG_CHECKS, sweepPhoneTouch } from './helpers/phone-touch.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5420';
const evidence = evidenceDir();
for (const viewer of [{ role: 'branch_manager' }, { role: 'super_admin' }]) clearStaleFailure(evidence, `norm-governance-${viewer.role}-failure.png`);
const report = { viewports: [], checks: [], errors: [], writes: [], phoneLayout: [] };

const manager = { id: 900001, account_type: 'employee', role: 'branch_manager', branch_ids: [4], branch_id: 4, full_name: 'Manager QA' };
const admin = { id: 900002, account_type: 'admin', role: 'super_admin', branch_ids: [], full_name: 'Admin QA' };
const product = { id: 6, name: 'Fixture Ring', main_category: 'gold-plain', norm_type: 'product', slab_count: 1, norm_total: 100, actual_total: 70, is_active: true, configured: true };
const branch = { id: 4, code: 'QA', name: 'Fixture Showroom', active_since: '2020-01-01' };
const slab = { id: 7, product_id: 6, min_weight: 0, max_weight: 10, avg_weight: 5, sort_order: 0 };
const pending = (viewer) => ({ id: 61, before_pcs: 100, proposed_pcs: 120, proposed_by_name: 'Manager QA', reason: 'Festival demand',
    created_at: new Date().toISOString(), can_approve: viewer.role !== 'branch_manager', can_withdraw: viewer.role === 'branch_manager' });
const grid = (viewer) => ({ product, branches: [branch], slabs: [slab], values: { 7: { 4: 100 } }, actuals: { 7: { 4: 70 } },
    coverage: { 4: true }, coverageStates: { 4: 'interim' }, actualMetrics: { 7: { 4: { pcs: 70, netWeight: 350, carat: null } } },
    actualsTotals: { grand: 70, byBranch: { 4: 70 }, bySlab: { 7: 70 } }, avgWeight: {}, sales3m: {},
    capacity: { 7: { 4: { commitments: 20, commitments_complete: true, allowance: 10, over_norm: 0, blocked_code: null } } },
    lastModified: { 7: { 4: { at: new Date().toISOString(), actor_name: 'Inventory QA' } } },
    pendingProposals: { 7: { 4: pending(viewer) } },
    meta: { unit: 'g', capacityRelevant: true, capacityAvailable: true, warnings: [], slabGaps: [], slabOverlaps: [], zeroWidthSlabIds: [],
        sourceCoverage: { date: new Date().toISOString().slice(0, 10), expectedBranches: 1, coveredBranches: 1, completeBranches: 1, interimBranches: 1, complete: true },
        normChangePolicy: { increasesNeedApproval: viewer.role === 'branch_manager', canApproveIncreases: viewer.role !== 'branch_manager', proposalsAvailable: true } } });
const proposalRow = (viewer) => ({ id: 61, status: 'pending', slab_id: 7, branch_id: 4, branch_code: 'QA', branch_name: 'Fixture Showroom', product_id: 6,
    product_name: 'Fixture Ring', main_category: 'gold-plain', min_weight: 0, max_weight: 10, before_pcs: 100, proposed_pcs: 120, current_pcs: 100,
    proposed_by: { name: 'Manager QA', role: 'branch_manager' }, reason: 'Festival demand', created_at: new Date().toISOString(), resolution: null,
    can_approve: viewer.role !== 'branch_manager', can_reject: viewer.role !== 'branch_manager', can_withdraw: viewer.role === 'branch_manager' });
const remapPreview = { fingerprint: 'f'.repeat(64), scopes: [{ scope_id: 8, outstanding_pcs: 3 }], outstanding_pcs: 3,
    lines: [{ branch_id: 4, commitment_id: 201, order_id: 1, order_no: 'VO-1', order_line_id: 2001, remaining_pcs: 2, measurement: 9, moves: true,
        from_scope_id: 8, from_norm_slab_id: 7, to_scope_id: 12, to_norm_slab_id: 11, to_slab: { min_weight: 8, max_weight: 10, is_top: true }, baseline_mode: 'extended' },
    { branch_id: 4, commitment_id: 202, order_id: 1, order_no: 'VO-1', order_line_id: 2002, remaining_pcs: 1, measurement: 3, moves: false,
        from_scope_id: 8, from_norm_slab_id: 7, to_scope_id: 8, to_norm_slab_id: 7, to_slab: { min_weight: 0, max_weight: 8, is_top: false }, baseline_mode: 'unchanged' }],
    blocked_lines: [], pending_receipt_order_ids: [], baseline_loss: { commitments: 0, pcs: 0 }, requires_acknowledgement: false,
    acknowledge_baseline_loss: false, can_apply: true };

const run = async (viewer, widths, scenario) => {
    const writes = [], calls = { capacity: 0 };
    await assertFixtureServer(base);
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    let page;
    try {
        const context = await browser.newContext();
        await context.addInitScript(user => { localStorage.setItem('sunaar.token', 'isolated-governance-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, viewer);
        await context.route('**/*', async route => {
            const req = route.request(), url = new URL(req.url());
            if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
            const live = answerLiveEvents(route); if (live) return live;
            if (req.method() !== 'GET') {
                const body = req.postDataJSON();
                writes.push({ method: req.method(), path: url.pathname, body });
                if (url.pathname === '/api/org/norms/values') return route.fulfill({ json: { saved: 0, changed: 0, unchanged: 0, proposed: 1,
                    proposals: [{ id: 62, status: 'pending', slab_id: 7, branch_id: 4, current_pcs: 100, proposed_pcs: 130, already_pending: false }] } });
                if (url.pathname === '/api/org/norms/proposals/61/reject') return route.fulfill({ json: { id: 61, status: viewer.role === 'branch_manager' ? 'withdrawn' : 'rejected', slab_id: 7, branch_id: 4, norm_pcs: 100, proposed_pcs: 120 } });
                if (url.pathname === '/api/org/norms/proposals/61/approve') return route.fulfill({ json: { id: 61, status: 'approved', slab_id: 7, branch_id: 4, norm_pcs: 120, proposed_pcs: 120 } });
                if (url.pathname === '/api/org/norms/products/6') return route.fulfill({ status: 409, json: { code: 'NORM_PRODUCT_HAS_OBLIGATIONS',
                    message: 'This product has 3 outstanding ordered pcs in 1 capacity scope. They must be received or cancelled before renaming or deactivating it.',
                    details: { scopes: [{ scope_id: 8, outstanding_pcs: 3 }] } } });
                if (url.pathname === '/api/org/norms/products/6/slab-layout') {
                    if (!body?.remap?.expected_fingerprint) return route.fulfill({ status: 409, json: { code: 'NORM_SLAB_REMAP_REQUIRED',
                        message: 'This layout affects 3 outstanding ordered pcs in 1 capacity scope. Review where each ordered line moves, then confirm to move them with the layout.',
                        details: { remap: remapPreview } } });
                    return route.fulfill({ json: { changed: true, product_id: 6, slabs: [slab], created: 1, updated: 1, deleted: 0, review_required_scope_ids: [8, 12],
                        review_required_scopes: [{ scope_id: 8, branch_id: 4, norm_slab_id: 7, interval_shrinks: true }, { scope_id: 12, branch_id: 4, norm_slab_id: 11, interval_shrinks: false }],
                        remap: { fingerprint: remapPreview.fingerprint, moved: 1, commitment_ids: [201], acknowledge_baseline_loss: false } } });
                }
                return route.fulfill({ status: 500, json: { message: 'Unexpected write in fixture' } });
            }
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: viewer } });
            if (url.pathname === '/api/org/branches/lookup') return route.fulfill({ json: { branches: [branch] } });
            if (url.pathname === '/api/org/norms/products') return route.fulfill({ json: { products: [product] } });
            if (url.pathname === '/api/org/norms/products/6/grid') return route.fulfill({ json: grid(viewer) });
            if (url.pathname === '/api/org/norms/proposals') return route.fulfill({ json: { data: [proposalRow(viewer)], pagination: { page: 1, perPage: 15, total: 1, pages: 1 }, counts: { pending: 1 } } });
            if (url.pathname === '/api/stock/norm-coverage/products/6/capacity') { calls.capacity += 1; return route.fulfill({ json: { available: true, capacity: {}, lastModified: {} } }); }
            return route.fulfill({ json: { rows: [], data: [], resources: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } } });
        });
        page = await context.newPage();
        page.setDefaultTimeout(20000);
        page.on('pageerror', error => report.errors.push(`${viewer.role}: ${error.message}`));
        const noOverflow = async label => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
        for (const width of widths) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(`${base}/stock/norms/gold-plain`, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.getByRole('button', { name: /^Norm increase approvals/ }).waitFor();
            await scenario({ page, width, writes, calls, noOverflow });
            await noOverflow(`${viewer.role} overflow ${width}`);
            await page.screenshot({ path: path.join(evidence, `norm-governance-${viewer.role}-${width}.png`), fullPage: true });
            report.viewports.push(`${viewer.role}-${width}`);
        }
        report.writes.push(...writes.map(({ method, path: at, body }) => ({ role: viewer.role, method, path: at, body })));
    } catch (error) {
        if (page) await page.screenshot({ path: path.join(evidence, `norm-governance-${viewer.role}-failure.png`), fullPage: true }).catch(() => {});
        throw error;
    } finally { await browser.close(); }
};

const openBranchOnMobile = async (page, width) => {
    if (width >= 980) return;
    const toggle = page.locator('.norms-mobile-view .mobile-branch-toggle:visible').first();
    await toggle.waitFor();
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
};
const visible = (page, locator) => locator.filter({ visible: true });
/* Phone layout (owner request 24-Sep-2026): the norms page with the showroom
   open, and the proposals queue sheet, at 360 / 390 / 430 on a touch screen. */
const phoneLayout = async (page, label) => {
    const open = async () => {
        await page.goto(`${base}/stock/norms/gold-plain`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.getByRole('button', { name: /^Norm increase approvals/ }).waitFor();
        await page.locator('.norms-main-actions').getByRole('button', { name: 'Reload', exact: true }).waitFor();
        await openBranchOnMobile(page, 360);
        await page.locator('.norms-mobile-view .mobile-norm-card').first().waitFor();
    };
    await sweepPhoneTouch(page, `${label} proposals`, { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
        await open();
        await page.getByRole('button', { name: /^Norm increase approvals, 1 awaiting/ }).click();
        await page.getByRole('dialog', { name: /^(Your norm increase proposals|Norm increase approvals)$/ }).getByText('100 pcs → 120 pcs').first().waitFor();
    } });
    await sweepPhoneTouch(page, `${label} /stock/norms/gold-plain`, { results: report.phoneLayout, open });
};
/* Batch 18: the grid's Approve / Withdraw buttons read their visible label ("Approve", "Withdraw"), and the
   structure actions read "Edit layout" / "Edit"; the patterns accept the older record-naming labels too. */

try {
    /* Branch manager: sees the pending increase, proposes another, withdraws. */
    await run(manager, [360, 1440], async ({ page, width, writes, calls }) => {
        await openBranchOnMobile(page, width);
        await visible(page, page.getByText('120 pcs · awaiting approval', { exact: true })).first().waitFor();
        assert.equal(await visible(page, page.getByRole('button', { name: /^Approve( QA.*)?$/ })).count(), 0, 'a branch manager never sees Approve');
        assert.equal(await page.getByRole('button', { name: /^Edit (slab )?layout$/ }).count(), 0, 'no layout editor for a showroom role');
        assert.equal(await page.getByRole('button', { name: /^Deactivate / }).count(), 0, 'no product deactivation for a showroom role');
        await visible(page, page.getByRole('button', { name: /^Withdraw( QA.*)?$/ })).first().waitFor();
        await page.getByText(/Interim completeness for 1 showroom/).waitFor();
        if (width === 1440) {
            await page.getByRole('columnheader', { name: /Interim/ }).waitFor();
            await page.locator('.norms-main-actions').getByRole('button', { name: /^Edit( norms)?$/ }).click();
            await page.getByRole('textbox', { name: 'QA norm pcs' }).filter({ visible: true }).first().fill('130');
            await page.getByRole('button', { name: /^Save norms/ }).click();
            const drawer = page.getByRole('dialog', { name: 'Save norm changes' });
            await drawer.getByText(/1 increase will be sent to inventory or admin for approval/).waitFor();
            await drawer.getByLabel('Reason for this change').fill('Festival demand rising');
            await drawer.getByRole('button', { name: 'Save and send for approval', exact: true }).click();
            await page.getByText(/1 increase sent to inventory or admin for approval/).waitFor();
            const save = writes.find(write => write.path === '/api/org/norms/values');
            assert.deepEqual(save.body, { values: [{ slab_id: 7, branch_id: 4, norm_pcs: 130 }], reason: 'Festival demand rising' });
            await page.getByRole('button', { name: /^Norm increase approvals, 1 awaiting/ }).click();
            const queue = page.getByRole('dialog', { name: 'Your norm increase proposals' });
            await queue.getByText('100 pcs → 120 pcs').first().waitFor();
            /* Proposals are RecordList cards (batch 18): the row actions sit in the card body, so open it first. */
            const proposalHead = queue.locator('.ax-list-card button.ax-list-head').first();
            if (await proposalHead.getAttribute('aria-expanded') !== 'true') await proposalHead.click();
            await queue.getByRole('button', { name: 'Withdraw', exact: true }).first().click();
            const confirm = page.getByRole('alertdialog', { name: 'Withdraw your proposal?' });
            await confirm.getByLabel('Reason (required)').fill('Entered by mistake');
            await confirm.getByRole('button', { name: 'Withdraw proposal', exact: true }).click();
            await page.getByText('Proposal withdrawn. The saved norm is unchanged.').waitFor();
            assert.deepEqual(writes.find(write => write.path === '/api/org/norms/proposals/61/reject').body, { reason: 'Entered by mistake' });
            assert.equal(calls.capacity, 0, 'the grid carried the capacity rows; no separate capacity request (W5-04)');
        }
        if (width !== 1440) await phoneLayout(page, 'branch manager');
        report.checks.push(`branch manager ${width}: pending increase shown, no approve, no structure controls, interim labelled`);
    });
    report.checks.push('branch manager increase is sent for approval with its reason; withdraw needs a reason; capacity rows come from the grid');

    /* Super admin: approves, is blocked from deactivating a product with orders, saves a layout through the remap preview. */
    await run(admin, [360, 1440], async ({ page, width, writes }) => {
        await openBranchOnMobile(page, width);
        await visible(page, page.getByRole('button', { name: /^Approve( QA.*)?$/ })).first().waitFor();
        await page.getByRole('button', { name: /^Norm increase approvals, 1 awaiting/ }).waitFor();
        if (width !== 1440) { await phoneLayout(page, 'super admin'); report.checks.push(`super admin ${width}: approve controls and badge`); return; }
        await visible(page, page.getByRole('button', { name: /^Approve( QA.*)?$/ })).first().click();
        const approve = page.getByRole('alertdialog', { name: 'Approve norm increase?' });
        await approve.getByText(/The ordering allowance grows as soon as you approve/).waitFor();
        assert.equal(await approve.getByRole('button', { name: 'Approve increase', exact: true }).isDisabled(), true, 'a reason is required');
        await approve.getByLabel('Reason (required)').fill('Approved for the festival');
        await approve.getByRole('button', { name: 'Approve increase', exact: true }).click();
        await page.getByText(/^Approved\. QA · Fixture Ring · 0-10 g is now 120 pcs\./).waitFor();

        await page.getByRole('button', { name: 'Deactivate Fixture Ring', exact: true }).click();
        const deactivate = page.getByRole('dialog', { name: 'Deactivate product' });
        await deactivate.getByLabel('Reason for this change').fill('Discontinued design');
        await deactivate.getByRole('button', { name: 'Deactivate product', exact: true }).click();
        await deactivate.getByText('This product cannot be deactivated yet.').waitFor();
        await deactivate.getByText(/must be received or cancelled first; ordered lines never move to another product/).waitFor();
        assert.equal(await deactivate.getByRole('button', { name: 'Deactivate product', exact: true }).isDisabled(), true, 'no retry and no remap offered');
        await deactivate.getByRole('button', { name: 'Cancel', exact: true }).click();
        const discard = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
        if (await discard.count()) await discard.getByRole('button', { name: 'Discard', exact: true }).click();
        await deactivate.waitFor({ state: 'hidden' });

        await page.getByRole('button', { name: /^Edit (slab )?layout$/ }).click();
        const layout = page.getByRole('dialog', { name: /^Edit slab layout/ });
        await layout.getByLabel('Max (g)').first().fill('8');
        await layout.getByRole('button', { name: 'Add another row', exact: true }).click();
        await layout.getByLabel('Min (g)').nth(1).fill('8');
        await layout.getByLabel('Max (g)').nth(1).fill('8');
        await layout.getByLabel('Avg (g)').first().fill('5');
        await layout.getByLabel('Avg (g)').nth(1).fill('8');
        await layout.getByLabel('Reason for this change').fill('Split the ring slab at 8 g');
        await layout.getByRole('button', { name: 'Save layout', exact: true }).click();
        await layout.getByText('Must be greater than Min. Exact-weight slabs are not allowed.').waitFor();
        await layout.getByLabel('Max (g)').nth(1).fill('10');
        await layout.getByLabel('Avg (g)').nth(1).fill('9');
        await layout.getByRole('button', { name: 'Save layout', exact: true }).click();
        await layout.getByText(/This layout changes slabs that hold 3 outstanding ordered pcs/).waitFor();
        /* Each ordered line is a card; its move is the card figure (repeated in its facts). */
        await layout.locator('.ax-list-head').getByText('0-10 g → 8-10 g').first().waitFor();
        await layout.locator('.ax-list-head').getByText('Stays in 0-10 g').first().waitFor();
        await layout.getByRole('button', { name: 'Save layout and move 1 ordered line', exact: true }).click();
        await page.getByText(/Slab layout saved; 1 ordered line moved with it\./).waitFor();
        const layoutWrites = writes.filter(write => write.path === '/api/org/norms/products/6/slab-layout');
        assert.equal(layoutWrites.length, 2);
        assert.equal(layoutWrites[0].body.remap, undefined, 'the first save only previews');
        assert.deepEqual(layoutWrites[1].body, { slabs: [{ id: 7, min_weight: 0, max_weight: 8, avg_weight: 5, sort_order: 0 }, { min_weight: 8, max_weight: 10, avg_weight: 9, sort_order: 1 }],
            reason: 'Split the ring slab at 8 g', remap: { expected_fingerprint: remapPreview.fingerprint, acknowledge_baseline_loss: false } });
        const review = page.getByRole('link', { name: 'Review QA scopes', exact: true });
        await review.waitFor();
        assert.equal(await review.getAttribute('href'), '/vendors/capacity-review?tab=scopes&branch_id=4');
        await page.getByText(/2 stock scopes of this product need re-review before ordering resumes\. Re-review first the scope whose slab got narrower\./).waitFor();
        assert.deepEqual(writes.find(write => write.path === '/api/org/norms/proposals/61/approve').body, { reason: 'Approved for the festival' });
        assert.deepEqual(writes.find(write => write.path === '/api/org/norms/products/6').body, { is_active: false, reason: 'Discontinued design' });
        report.checks.push('super admin 1440: approve needs a reason; deactivation blocked by outstanding orders with no remap; exact-weight row refused; remap preview then confirmed save; re-review links');
    });
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.errors.push(error.message);
    throw error;
} finally {
    await fs.writeFile(path.join(evidence, 'norm-governance-browser.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
}
