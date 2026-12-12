import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const run = async () => {
    const files = [
        '00-schemas.sql',           // create schemas + move public tables into them
        'schema.sql',
        /* Daily Stock Movement Ledger, phase 1 (May-2026). These three were
           applied once by scripts/run-analytics-migration.mjs and were never
           on this list, so a FRESH database had no stock sync log, no system
           flags, no per-day sync, no branch heal queue and no ledger tables -
           and the stock import failed on its very first run, because
           stockStorage.service.js inserts against the WIDENED stock key
           (snapshot_date, _tag_id, _branch_id) that only the uk fix creates.
           All three are IF NOT EXISTS inside BEGIN/COMMIT, so re-running them
           against the live database, which already has them, changes nothing.
           They need inventory.stock_snapshots and core.branches, so they run
           after schema.sql; the ledger file must precede
           2026_09_23_ledger_sync_log_partial.sql, which widens its CHECK. */
        'migrations/2026_05_28_inventory_parity.sql',   // inventory sync_log, system_flags, branch_day_sync, branch heal queue
        'migrations/2026_05_28_stock_uk_branch_fix.sql', // stock natural key widened to include the showroom
        'migrations/2026_05_28_analytics_ledger.sql',   // analytics ledger, tag movement events, ledger sync log and heal queue
        /* Needs the norm tables from schema.sql. Apply before the norm service
           that no longer runs this DDL, dedupe and backfill on GET requests. */
        'migrations/2026_09_16_norm_schema_consolidation.sql', // Norm DDL moved off request paths; MFG dedupe; one-time avg backfill
        'training-schema.sql',      // Training & Resources catalogue + engagement sessions
        'migrations/2026_09_14_training_session_start.sql', // Coordinated required start-operation key; old history preserved
        'sales-schema.sql',
        'migrations/2026_09_14_sales_audit_identity.sql', // Existing audit events: full source identity and immutable evidence
        'migrations/2026_09_14_sales_audit_reviews.sql', // Coordinated rollout: append-only source-anchored reviews
        /* Needs only the sales schema from sales-schema.sql. Apply before the
           What Is Sold photo endpoints; until then they answer 409
           STORAGE_NOT_CONFIGURED and order lines carry no piece photos. */
        'migrations/2026_10_04_what_is_sold_photos.sql', // Approved (4-Oct-2026) up to 5 photos per What Is Sold piece
        'payments-schema.sql',
        'payments-views.sql',
        /* OB-23: the one SQL form of the shared "reachable mobile" rule
           (crm.junk_mobile / crm.linkable_mobile). It needs only the crm
           schema, and customer-reference-schema.sql calls it, so it runs
           before crm-schema.sql and a suite can apply it on its own. */
        'migrations/2026_09_26_shared_mobile_rule.sql', // OB-23: crm.junk_mobile + crm.linkable_mobile
        'crm-schema.sql',
        'migrations/2026_12_05_celebration_manager_events.sql', // Existing occasion invitations used by the call list
        'migrations/2026_12_06_occasion_wish_evidence.sql', // Optional private evidence on an existing wish
        /* Needs crm.scheme_call_events from crm-schema.sql. Apply before the
           scheme-calling service that writes request_key/request_fingerprint. */
        'migrations/2026_09_15_scheme_call_idempotency.sql', // Scheme call request keys: idempotent appends
        'migrations/2026_09_13_customer_workflows.sql', // Approved durable customer tasks, calls and audit
        /* Needs crm.customers from crm-schema.sql (no FK into payments or
           kitty). Apply before the link endpoint writes; until then readers
           fall back to source links and report storage_not_configured. */
        'migrations/2026_09_21_customer_link_overrides.sql', // Approved (OQ-04) append-only manual bill / Kitty link and unlink
        /* MUST follow the file above, which creates the table: this only widens
           its entity_type CHECK. Until it is applied, identity READS still work
           (they simply find no override rows) but an identity write is refused
           by the two-value CHECK. */
        'migrations/2026_09_25_customer_identity_links.sql', // OB-23: customer identity across showrooms (entity_type 'customer_identity')
        /* Needs core.branches (schema.sql) and crm.customers (crm-schema.sql).
           Apply before the reception import stages or publishes: until then
           file checks still run, every write answers 409
           storage_not_configured, and history and figures say the same. */
        'migrations/2026_09_22_reception_visits.sql', // Approved (OQ-04) reception register imports and walk-in visits (W11-01)
        /* Needs hr.employees and core.branches from schema.sql, and the crm
           schema from 00-schemas.sql. Does not replace crm.walkin_visits.
           Apply before anyone can sign in as a greeter or open the floor. */
        'migrations/2026_09_27_floor_greeter.sql', // Floor gate: greeter role, roster, rotation, visits, notes
        'migrations/2026_09_29_floor_no_walking.sql', // Floor gate: "no walking" today and walking band (needs the file above)
        'migrations/2026_09_30_floor_not_purchased_reason.sql', // Floor gate: RSO's reason a customer did not buy (needs 2026_09_27)
        'migrations/2026_12_04_floor_np_lead_outbox.sql', // Apply before deploying the RSO close path that queues new NP visits
        'integrations-schema.sql', // encrypted external-service connections (WhatsApp Business)
        'migrations/2026_11_01_report_sync_control.sql', // Approved integrations sync control; needs core.branches only
        'migrations/2026_11_01_report_sync_observed.sql', // Additive partial observations on approved control tables; never verified progress
        'migrations/2026_11_01_report_sync_verified.sql', // Explicit source binding, recurring verified refresh, retirement and bounded alert state
        'vendors-schema.sql',       // vendor module: accounts, products, orders, audit
        /* Needs identity.admins, hr.employees and vendors.accounts, so it runs
           after vendors-schema.sql. Apply before the auth code that reads it. */
        'migrations/2026_09_15_session_version.sql', // session_version column on all three account tables
        /* Needs only the audit schema from 00-schemas.sql. Apply before the
           org code that writes it: user, admin, showroom, staff and category
           changes fail closed (409 ENTITY_AUDIT_NOT_CONFIGURED) without it. */
        'migrations/2026_09_20_entity_change_events.sql', // Approved (OQ-04) append-only master data change history
        /* Needs vendors.orders from vendors-schema.sql, and must follow it:
           that file keeps the 8-status CHECK only when no widened one exists.
           Apply before the order service that writes status 'dispatched'. */
        'migrations/2026_09_16_vendor_order_dispatched.sql', // Vendor Dispatched step: status, dispatch date and reference
        'migrations/2026_09_13_vendor_availability.sql', // Existing vendor availability: explicit zero, no implicit one
        'migrations/2026_09_13_order_capacity.sql', // Approved capacity, commitments and idempotency
        'migrations/2026_09_13_stock_receipts.sql', // Approved receipt verification and stock reconciliation
        /* Must follow 2026_09_13_stock_receipts.sql, which re-adds the
           seven-state CHECK on every run; this widens it again (U200 d). */
        'migrations/2026_09_24_stock_receipts_represented_state.sql', // Receipt state 'represented_in_stock' (OWNER_DECISIONS batch 8)
        'migrations/2026_09_13_stock_source_proof_index.sql', // Existing stock audit: latest branch/date source proof
        'targets-schema.sql',       // Target vs Achievement: schemes, heads, store/rso targets
        'migrations/2026_11_02_staff_incentive_gates.sql', // Explicit per-class staff gate configuration, including empty lists
        'migrations/2026_11_02_rso_target_removal.sql', // Super Admin target-list exclusion, separate from alert dismissal
        'migrations/2026_11_03_showroom_sale_scope.sql', // Showroom sale: Others included from Nov 2026 (default none)
        /* MUST follow targets-schema.sql, which creates the table: this only
           widens the kitty_negative_basis CHECK of a database built before
           16-Oct-2026. Until it is applied, saving a month on "Carry to next
           cycle, cut on last" is refused by the two-value CHECK; every other save
           and every payout read work as before. */
        'migrations/2026_10_16_kitty_carry_next_period.sql', // RSO Kitty negative basis 'carry_next_period' (owner 16-Oct-2026)
        'collections-schema.sql',   // RSO collection pipeline (SP_RSO_Daily_Performance)
        'kitty-schema.sql',         // Kitty saving-scheme pipeline (SP_RSO-Wise-New-AND-PreMatured-Reports_HO)
        /* Needs kitty.period_performance from the file above. Apply before
           the sync that records day windows; until then the sync skips them
           and FTD keeps showing the covering period. */
        'migrations/2026_10_01_kitty_day_windows.sql', // Kitty day windows for FTD (owner decision 24-Sep-2026)
        'orders-schema.sql',        // Advance-order status pipeline (SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo)
        'google-reviews-schema.sql',     // Google-review exports + n8n ingest_review()
        'customer-reference-schema.sql', // Showroom referral register + n8n ingest_referral()
        /* Needs analytics.ledger_sync_log from
           migrations/2026_05_28_analytics_ledger.sql, which now runs earlier
           in this list. The file still skips itself when that table is
           absent. Apply before a ledger build can record 'partial' (a roster
           showroom missing from the closing snapshot); until then that UPDATE
           violates the old CHECK and the missing showroom is never queued for
           heal. */
        'migrations/2026_09_23_ledger_sync_log_partial.sql', // Ledger build status 'partial' allowed (U096)
        /* sells on core.branches. Before the roster view, which selects the
           column and must stay last. KHO is set false here; other warehouses
           are marked in the organisation UI. This file does not replace the
           view — the roster file is the only definition, so a later deploy
           cannot drop sells. */
        'migrations/2026_09_28_branch_sells.sql',
        /* Branch roster — core.branches.opened_on + core.v_active_branches.
           MUST stay last: the view's active_since reads sales.transactions,
           inventory.stock_snapshots, payments.collections and
           collections.daily_performance, so every one of those schemas has
           to exist first. It also selects sells, so the file above has to
           have added that column already.
           Fully idempotent (ADD COLUMN IF NOT EXISTS / CREATE OR REPLACE
           VIEW / CREATE INDEX IF NOT EXISTS), so it is safe on every deploy.
           Listed here rather than left in migrations/ because the app now
           depends on the view at boot — six healers, the Sales Overview
           roster, Stock Norms coverage and Targets all query it, and a
           deploy that skipped it would 500 those pages. */
        'migrations/2026_08_19_branch_roster.sql',
    ];
    for (const f of files) {
        const fullPath = path.join(__dirname, f);
        if (!fs.existsSync(fullPath)) continue;
        const sql = fs.readFileSync(fullPath, 'utf8');
        console.log(`→ Applying ${f} ...`);
        await pool.query(sql);
        console.log(`✓ ${f} applied.`);
    }
    await pool.end();
};

run().catch((err) => {
    console.error('✗ Migration failed:', err.message);
    if (err.detail)   console.error('   detail :', err.detail);
    if (err.hint)     console.error('   hint   :', err.hint);
    if (err.where)    console.error('   where  :', err.where);
    if (err.position) console.error('   pos    :', err.position);
    if (err.routine)  console.error('   routine:', err.routine);
    process.exit(1);
});
