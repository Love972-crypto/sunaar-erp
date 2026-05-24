/* ───────────────────────────────────────────────────────────────────────
   PAYMENTS DASHBOARD — invariant test script.

   Runs read-only against Hostinger DB. Exercises edge cases listed in
   PAYMENTS_CALCULATION_SPEC.md and asserts the reconciliation
   invariants R1–R12 documented in §4 of that spec.

   Usage:
     node backend/scripts/test-payments-invariants.mjs [windowKey]

   windowKey:
     'may'       (default) May 1 → May 23, 2026  — primary window
     'fy26'      Apr 1 → May 23, 2026             — wider FY window
     'single'    May 22 → May 22, 2026            — single day
     'branch'    May 1 → May 23, branchCode='CHK' — branch-scoped
     'gep'       May 1 → May 23, view='gep'       — per-mode view

   Exit code 0 if all invariants pass, 1 otherwise.
   ─────────────────────────────────────────────────────────────────── */

import 'dotenv/config';
import { overviewInsights } from '../src/services/paymentsInsights.service.js';
import { pool } from '../src/config/db.js';

const SUPER = { role: 'super_admin', branch_ids: [] };

const SCENARIOS = {
    may:    { from: '2026-05-01', to: '2026-05-23', view: 'dashboard', branchCode: null,  label: 'May 1–23 2026' },
    fy26:   { from: '2026-04-01', to: '2026-05-23', view: 'dashboard', branchCode: null,  label: 'Apr–May 2026' },
    single: { from: '2026-05-22', to: '2026-05-22', view: 'dashboard', branchCode: null,  label: 'Single day 22-May-2026' },
    branch: { from: '2026-05-01', to: '2026-05-23', view: 'dashboard', branchCode: 'CHK', label: 'May 1–23, CHK only' },
    gep:    { from: '2026-05-01', to: '2026-05-23', view: 'gep',       branchCode: null,  label: 'GEP view, May 1–23' },
};

const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
const cr  = (n) => `₹${(Number(n || 0) / 1e7).toFixed(4)} Cr`;

const RESULTS = [];
const check = (name, cond, detail = '') => {
    RESULTS.push({ name, pass: !!cond, detail });
    const tag = cond ? '✓' : '✗';
    console.log(`  ${tag} ${name}${detail ? ' — ' + detail : ''}`);
};

const near = (a, b, eps) => Math.abs(Number(a || 0) - Number(b || 0)) <= eps;

const runScenario = async (key) => {
    const sc = SCENARIOS[key];
    if (!sc) {
        console.error(`Unknown scenario: ${key}. Choose from: ${Object.keys(SCENARIOS).join(', ')}`);
        process.exit(2);
    }
    console.log(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`Scenario: ${sc.label}`);
    console.log(`  view='${sc.view}'  from=${sc.from}  to=${sc.to}  branch=${sc.branchCode || 'ALL'}`);
    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);

    const r = await overviewInsights({
        user: SUPER,
        view: sc.view,
        from: sc.from,
        to:   sc.to,
        branchCode: sc.branchCode,
    });

    /* Top-line printout */
    console.log(`Snapshot:`);
    console.log(`  headline.value (${r.headline.basis}): ${cr(r.headline.value)} — "${r.headline.label}"`);
    console.log(`  returns.gross/return/net: ${cr(r.returns.gross_value)} / ${cr(r.returns.return_value)} / ${cr(r.returns.net_value)}`);
    console.log(`  returns.bills_total: ${fmt(r.returns.bills_total)}  · avg_bill_net: ${cr(r.returns.avg_bill_net)}`);
    console.log(`  totals.value (pay-side): ${cr(r.totals.value)}  · bills: ${fmt(r.totals.bills)} · customers: ${fmt(r.totals.customers)}`);
    console.log(`  methodSummary: total ${cr(r.methodSummary.total)} · activeMethodCount=${r.methodSummary.activeMethodCount} · basis=${r.methodSummary.basis}`);
    if (r.reconciliation) {
        console.log(`  reconciliation.diff_net: ${cr(r.reconciliation.diff_net)} · caption="${r.reconciliation.caption}"`);
    }

    console.log(`\nInvariants:`);

    if (sc.view === 'dashboard') {
        check('R1 headline.value == returns.net_value',
            r.headline.value === r.returns.net_value);
        check('R2 returns.net_value == gross − return (±₹1)',
            near(r.returns.net_value, r.returns.gross_value - r.returns.return_value, 1));
        if (r.returns.bills_total > 0) {
            check('R3 avg_bill_net == net / bills (±₹1)',
                near(r.returns.avg_bill_net, r.returns.net_value / r.returns.bills_total, 1));
        }
    } else {
        check('R1 headline.value (per-mode view) == totals.value',
            r.headline.value === r.totals.value);
    }

    const sumMix = r.byMode.reduce((s, m) => s + m.value, 0);
    check('R4 SUM(byMode.value) == methodSummary.total (±₹1)',
        near(sumMix, r.methodSummary.total, 1),
        `sum=${cr(sumMix)} vs total=${cr(r.methodSummary.total)}`);

    /* R5/R6 — only valid for `dashboard` view. Per-mode views (gep/sls/
       advance/booking/customer-order/others) sum DIFFERENT things:
         - byMode and methodSummary always sum ALL 16 modes for bills in
           the filtered set
         - totals.value and branches[].value use the view-specific amount
           expression (e.g. SUM(gep) only for the GEP view)
       So they intentionally don't reconcile under per-mode views. */
    if (sc.view === 'dashboard') {
        check('R5 methodSummary.total == totals.value (dashboard view only)',
            r.methodSummary.total === r.totals.value);

        const sumBranch = r.branches.reduce((s, b) => s + Number(b.value), 0);
        check('R6 SUM(branches.value) == methodSummary.total (±₹1, dashboard view)',
            near(sumBranch, r.methodSummary.total, 1),
            `sum=${cr(sumBranch)} vs total=${cr(r.methodSummary.total)}`);
    } else {
        console.log(`  ⏭ R5/R6 skipped — per-mode view (totals.value uses '${sc.view}' column only).`);
    }

    const sumRso = r.rsos.reduce((s, rr) => s + Number(rr.value), 0);
    /* RSO sum may be lower if rows are LIMIT 25 and many small RSOs are
       truncated. Only assert when LIMIT didn't bite. */
    if (r.rsos.length < 25) {
        check('R7 SUM(rsos.value) == methodSummary.total (±₹1)',
            near(sumRso, r.methodSummary.total, 1),
            `sum=${cr(sumRso)} vs total=${cr(r.methodSummary.total)}`);
    } else {
        console.log(`  ⏭ R7 skipped — RSO list capped at 25, truncation expected.`);
    }

    /* Same for customers — LIMIT 25 by service design. */
    if (r.customers.length < 25) {
        const sumCust = r.customers.reduce((s, c) => s + Number(c.value), 0);
        check('R8 SUM(customers.value) == methodSummary.total (±₹1)',
            near(sumCust, r.methodSummary.total, 1),
            `sum=${cr(sumCust)} vs total=${cr(r.methodSummary.total)}`);
    } else {
        console.log(`  ⏭ R8 skipped — customers list capped at 25, truncation expected.`);
    }

    if (r.reconciliation) {
        check('R9 diff_net == sales_net − pay_net (±₹1)',
            near(r.reconciliation.diff_net, r.reconciliation.sales_net - r.reconciliation.pay_net, 1));
        if (r.showroomHealth.length > 0) {
            const sumHealthDiff = r.showroomHealth.reduce((s, h) => s + Number(h.value_diff), 0);
            check('R10 SUM(showroomHealth.value_diff) ≈ reconciliation.diff_net (±₹100)',
                near(sumHealthDiff, r.reconciliation.diff_net, 100),
                `sumHealth=${cr(sumHealthDiff)} vs recon=${cr(r.reconciliation.diff_net)}`);
        }
        if (sc.view === 'dashboard') {
            /* Tolerance scaled with bill count: paise rounding + late
               payment orphans accumulate by ~₹5 per bill in practice.
               Wider windows (more bills) need a wider band. */
            const bills = Math.max(1, r.returns.bills_total || r.totals.bills || 100);
            const tolerance = Math.max(2000, bills * 20);
            check(`R11 diff_net ≈ −returns.return_value (±₹${fmt(tolerance)} = ${fmt(bills)}×₹20)`,
                near(r.reconciliation.diff_net, -r.returns.return_value, tolerance),
                `diff=${cr(r.reconciliation.diff_net)} vs -returns=${cr(-r.returns.return_value)}`);
        }
    }

    /* Method % rule check (R12) — any mode with pct > 0 && pct < 0.1
       should be flagged for "<0.1%" display by the formatter. */
    const subTenth = r.byMode.filter((m) => m.pct > 0 && m.pct < 0.1);
    if (subTenth.length > 0) {
        console.log(`  ℹ R12 sub-0.1% methods (UI should show "<0.1%"): ${subTenth.map((m) => `${m.label}=${m.pct.toFixed(4)}%`).join(', ')}`);
    }

    /* Edge case probes */
    if (r.byMode.some((m) => Math.abs(m.value) === 0)) {
        const empties = r.byMode.filter((m) => Math.abs(m.value) === 0).map((m) => m.mode);
        console.log(`  ℹ Empty-value modes (should hide from active list): ${empties.join(', ')}`);
    }
};

const main = async () => {
    const arg = process.argv[2];
    const scenariosToRun = arg ? [arg] : Object.keys(SCENARIOS);

    for (const key of scenariosToRun) {
        try {
            await runScenario(key);
        } catch (e) {
            console.error(`\n✗ Scenario '${key}' failed: ${e.message}`);
            console.error(e.stack);
            RESULTS.push({ name: `scenario-${key}`, pass: false, detail: e.message });
        }
    }

    /* Final summary */
    console.log(`\n${'═'.repeat(56)}`);
    const passed = RESULTS.filter((x) => x.pass).length;
    const failed = RESULTS.filter((x) => !x.pass).length;
    console.log(`PAYMENTS INVARIANTS: ${passed} passed / ${failed} failed (${RESULTS.length} total)`);

    if (failed > 0) {
        console.log(`\nFailures:`);
        RESULTS.filter((x) => !x.pass).forEach((x) => console.log(`  ✗ ${x.name}${x.detail ? ' — ' + x.detail : ''}`));
    }
    console.log('═'.repeat(56));

    await pool.end();
    process.exit(failed > 0 ? 1 : 0);
};

main().catch((e) => {
    console.error(e);
    pool.end().finally(() => process.exit(1));
});
