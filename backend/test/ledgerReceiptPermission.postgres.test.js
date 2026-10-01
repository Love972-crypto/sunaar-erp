/* U098 (W5-08): the real permission-denied path for ledger receipt
 * verification, on a disposable PostgreSQL database.
 *
 * The loopback test role (sunaar_test) is a superuser, so it bypasses every
 * privilege and the non-superuser branch in ledgerPagination.test.js never
 * runs there. This suite instead gives the application pool exactly ONE
 * connection (PG_POOL_MAX=1, read by src/config/db.js), switches that
 * connection to a throw-away NOLOGIN role that may read core, analytics and
 * inventory but NOT inventory.stock_receipt_reconciliations (SET ROLE), and
 * checks that the ledger then reports receipt verification as unavailable:
 * unknown, never zero, and the verified-inward drill says so too.
 *
 * Runs only with LEDGER_TEST_URL naming a newly created, empty loopback
 * database (sunaar_ledger_test_*), with DB_* pointing at the same database
 * (requireDisposableUrl). The role name carries random hex and is always
 * dropped in `finally`: roles are cluster-wide. The database itself is never
 * created, reused or dropped here; the caller creates it empty and drops it. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* Before db.js is loaded: the application pool gets a single connection, so
   the SET ROLE below applies to every query the controller makes. */
process.env.PG_POOL_MAX = '1';
const { pool } = await import('../src/config/db.js');
const { getLedger, getLedgerEvents } = await import('../src/controllers/ledger.controller.js');
const { invalidateRoster } = await import('../src/services/branchRoster.service.js');

const pg = await requireDisposableUrl('LEDGER_TEST_URL', /^sunaar_ledger_test_[a-z0-9_]+$/, {
    appPool: process.env.LEDGER_TEST_URL ? pool : null,
});

after(async () => {
    await pg.close();
    await pool.end().catch(() => {});
});

const responseHarness = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return body; },
        setHeader() {},
        end() {},
    };
    return { res, state };
};

const DATE = '2026-09-13';

/* The same migration and fixture as the verified-inward suite: three arrivals
   at A01, T1 and T2 proven by reflected receipts after they arrived. */
const seed = async (db) => {
    await db.query(fs.readFileSync(new URL('../db/migrations/2026_05_28_analytics_ledger.sql', import.meta.url), 'utf8'));
    await db.query(`
        CREATE SCHEMA core;
        CREATE TABLE core.branches (id integer PRIMARY KEY, code text NOT NULL, name text NOT NULL, is_active boolean NOT NULL DEFAULT TRUE,
            city text, opened_on date, sells BOOLEAN NOT NULL DEFAULT TRUE);
        -- Production shape: the view carries is_active and applies no filter.
        CREATE VIEW core.v_active_branches AS
            SELECT b.id, b.code, b.name, b.city, b.is_active, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
        INSERT INTO core.branches VALUES (1, 'A01', 'Alpha', TRUE, NULL, '2026-01-01');
        INSERT INTO analytics.daily_stock_ledger (ledger_date, _branch_id, main_category, open_pcs, new_arrival_pcs, new_arrival_weight, close_pcs)
        VALUES ('${DATE}', 1, 'gold-plain', 10, 3, 6.000, 13);
        INSERT INTO analytics.tag_movement_events (event_date, _tag_id, event_type, to_branch_id, main_category, net_weight, source)
        VALUES ('${DATE}', 'T1', 'arrival', 1, 'gold-plain', 1.000, 'snapshot_diff'),
               ('${DATE}', 'T2', 'arrival', 1, 'gold-plain', 2.000, 'snapshot_diff'),
               ('${DATE}', 'T3', 'arrival', 1, 'gold-plain', 3.000, 'snapshot_diff');
        CREATE SCHEMA inventory;
        CREATE TABLE inventory.stock_receipt_reconciliations (
            id BIGSERIAL PRIMARY KEY,
            receipt_line_id BIGINT NOT NULL,
            commitment_id BIGINT NOT NULL,
            stock_tag_id TEXT NOT NULL,
            snapshot_date DATE NOT NULL,
            source_reference TEXT NOT NULL,
            snapshot_fingerprint TEXT NOT NULL,
            stock_evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
            state TEXT NOT NULL DEFAULT 'reflected' CHECK (state IN ('reflected','reversed')),
            reconciled_by_type TEXT NOT NULL,
            reconciled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            reversed_at TIMESTAMPTZ,
            UNIQUE (receipt_line_id, stock_tag_id)
        );
        INSERT INTO inventory.stock_receipt_reconciliations
            (receipt_line_id, commitment_id, stock_tag_id, snapshot_date, source_reference, snapshot_fingerprint, state, reconciled_by_type, stock_evidence)
        VALUES (1, 1, 'T1', '2026-09-15', 'RCPT-1', 'fp1', 'reflected', 'system', '{"branch_id": 1}'),
               (2, 1, 'T2', '2026-09-14', 'RCPT-2', 'fp2', 'reflected', 'system', '{"branch_id": 1}');`);
};

test('PostgreSQL: a role without SELECT on the reconciliations sees receipt verification as unavailable, never zero', { skip: pg.skip }, async () => {
    const role = `sunaar_ledger_norecon_${crypto.randomBytes(6).toString('hex')}`;
    let roleCreated = false;
    let roleSet = false;
    invalidateRoster();
    try {
        await seed(pg.pool);

        /* Control: as the (superuser) test role, verification is available. */
        const control = responseHarness();
        await getLedger({ query: { date: DATE } }, control.res);
        assert.equal(control.state.status, 200, JSON.stringify(control.state.body));
        assert.equal(control.state.body.receipt_verification.available, true);
        assert.equal(control.state.body.totals.verified_inward_pcs, 2);

        await pg.pool.query(`CREATE ROLE ${role} NOLOGIN`);
        roleCreated = true;
        await pg.pool.query(`GRANT USAGE ON SCHEMA core, analytics, inventory TO ${role};
            GRANT SELECT ON ALL TABLES IN SCHEMA core, analytics, inventory TO ${role};
            REVOKE SELECT ON inventory.stock_receipt_reconciliations FROM ${role};`);

        /* The pool's single connection now runs as that role. */
        const client = await pool.connect();
        try {
            await client.query(`SET ROLE ${role}`);
            roleSet = true;
        } finally {
            client.release();
        }
        /* No failing query on this pool: pg-pool destroys a client whose query
           errors, and the replacement connection would not carry the role. */
        const whoAmI = async () => (await pool.query(`SELECT current_user AS name,
                (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
                has_table_privilege('inventory.stock_receipt_reconciliations', 'SELECT') AS reads_reconciliations,
                has_table_privilege('analytics.daily_stock_ledger', 'SELECT') AS reads_ledger`)).rows[0];
        assert.deepEqual(await whoAmI(), { name: role, superuser: false, reads_reconciliations: false, reads_ledger: true },
            'the single app connection runs as the restricted role, which reads the ledger but not the reconciliations');

        invalidateRoster();
        const denied = responseHarness();
        await getLedger({ query: { date: DATE } }, denied.res);
        assert.equal(denied.state.status, 200, JSON.stringify(denied.state.body));
        assert.equal(denied.state.body.receipt_verification.available, false);
        assert.equal(denied.state.body.totals.verified_inward_pcs, null, 'unknown, never 0');
        assert.equal(denied.state.body.totals.unverified_arrival_pcs, null);
        assert.equal(denied.state.body.anomalies.arrival_verification_conflicts, null);
        assert.equal(denied.state.body.totals.new_arrival_pcs, 3, 'the rest of the ledger still loads');
        const gold = denied.state.body.branches[0].categories.find((c) => c.main_category === 'gold-plain');
        assert.equal(gold.verified_inward_pcs, null);

        const drill = responseHarness();
        await getLedgerEvents({ query: { date: DATE, eventType: 'verified_inward' } }, drill.res);
        assert.equal(drill.state.status, 200, JSON.stringify(drill.state.body));
        assert.equal(drill.state.body.available, false);
        assert.deepEqual(drill.state.body.rows, []);
        assert.equal((await whoAmI()).name, role, 'both reads ran on the restricted connection');
    } finally {
        if (roleSet) {
            const client = await pool.connect();
            try { await client.query('RESET ROLE'); } finally { client.release(); }
        }
        if (roleCreated) {
            await pg.pool.query(`DROP OWNED BY ${role}`);
            await pg.pool.query(`DROP ROLE ${role}`);
        }
        const { rows: leftover } = await pg.pool.query('SELECT rolname FROM pg_roles WHERE rolname = $1', [role]);
        assert.deepEqual(leftover, [], 'the throw-away role never outlives the run');
        invalidateRoster();
        await pg.pool.query('DROP SCHEMA IF EXISTS inventory CASCADE; DROP SCHEMA IF EXISTS analytics CASCADE; DROP SCHEMA IF EXISTS core CASCADE;');
    }
});
