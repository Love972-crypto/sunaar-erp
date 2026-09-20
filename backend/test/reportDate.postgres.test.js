import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { dateOnly } from '../src/utils/dateOnly.js';
import { buildStoreDashboardRows } from '../src/services/targetDashboard.rules.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

// This suite only evaluates literals and never reads or writes a relation, so it
// may share PAYMENTS_TEST_URL with paymentsInsights after that suite has created
// its fixtures. Loopback host and database-name guards still apply.
const disposable = await requireDisposableUrl('PAYMENTS_TEST_URL', /^sunaar_payments_test_[a-z0-9_]+$/, { requireEmpty: false });
after(() => disposable.close());
test('real PostgreSQL DATE preserves opening day and keeps a next-month showroom out of the prior month', { skip: disposable.skip }, async () => {
    const client = new pg.Client(disposable.connection);
    await client.connect();
    try {
        const result = await client.query("SELECT '2026-01-01'::date AS opening, '2026-10-01'::date AS future");
        assert.ok(result.rows[0].opening instanceof Date);
        assert.equal(dateOnly(result.rows[0].opening), '2026-01-01');
        const rows = buildStoreDashboardRows({ month: '2026-09-01',
            roster: [{ id: 1, code: 'DATE', name: 'Date fixture', active_since: result.rows[0].future }],
            targets: [], storeActuals: new Map([[1, { sale: 100 }]]), kittyActuals: new Map() });
        assert.equal(rows[0].active_since, '2026-10-01');
        assert.equal(rows[0].coverage_state, 'not_open');
        assert.equal(rows[0].heads.sale.actual, null);
    } finally { await client.end(); }
});
