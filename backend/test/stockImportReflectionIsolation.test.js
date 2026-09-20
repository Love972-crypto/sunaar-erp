/* GAP-01, isolation: a receipt reflection may never cost the stock import its
 * rows — and that has to hold for the UNEXPECTED failure too, not only the
 * ones the receipt guards already name.
 *
 * The hazard this suite pins down. saveStockSnapshot publishes each branch
 * inside SAVEPOINT capacity_publish and RELEASEs it on success; the reflection
 * runs immediately after that release, inside the same try. So an error raised
 * by the reflection would reach a catch whose first statement is
 * `ROLLBACK TO SAVEPOINT capacity_publish` — a savepoint that no longer exists.
 * PostgreSQL answers that with 3B001 (confirmed on the loopback cluster:
 * `BEGIN; SAVEPOINT cp; RELEASE SAVEPOINT cp; ROLLBACK TO SAVEPOINT cp;`
 * → ERROR: savepoint "cp" does not exist). The raise would then come from
 * inside the handler, escape the publication loop and roll back the whole
 * import. The stock source is today-only and a day can never be fetched again,
 * so that would trade an irreplaceable day of stock for a receipt.
 *
 * Two defences, and this suite checks both:
 *   1. reflectVerifiedReceiptsForBranchTx NEVER throws. Every exit is a
 *      summary, with the reason in `failures` — including a bad argument, a
 *      half-applied schema, and a SAVEPOINT or ROLLBACK statement that is
 *      itself what failed. It also never issues a ROLLBACK TO a savepoint it
 *      has not successfully taken, which would raise 3B001 from inside its own
 *      handler.
 *   2. The call site catches anyway and never rethrows, so the promise does not
 *      rest on one file. That catch issues no SQL of its own: the exact
 *      savepoint sequence a publication runs is a contract that
 *      stockStorageSource.test.js pins down statement by statement.
 *
 * No database and no connection: the tests drive the function with a fake
 * client that records the SQL it is given and fails whichever statement the
 * case is about.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reflectVerifiedReceiptsForBranchTx } from '../src/services/stockReceipt.service.js';
import { pool } from '../src/config/db.js';

test.after(async () => { await pool.end().catch(() => {}); });

const EMPTY = { branch_id: 4, attempted: 0, reconciled: 0, pending: 0, reflected_pcs: 0, failures: [] };

/** A client that answers the reflection's reads and fails one chosen statement. */
const fakeClient = ({ failOn, configured = true, receipts = [] } = {}) => {
    const sql = [];
    return {
        sql,
        query: async (queryText, values) => {
            const statement = String(queryText).trim();
            sql.push(statement.replace(/\s+/g, ' ').slice(0, 80));
            if (failOn && failOn.test(statement)) {
                throw Object.assign(new Error(`fixture failure: ${statement.slice(0, 40)}`), failOn.error);
            }
            if (/to_regclass/.test(statement)) return { rows: [{ configured }] };
            if (/FROM inventory\.stock_receipts/.test(statement)) return { rows: receipts, rowCount: receipts.length };
            return { rows: [], rowCount: 0, values };
        },
    };
};
const failing = (pattern, error) => Object.assign(new RegExp(pattern.source, pattern.flags), { error });

test('a bad branch id is reported, never raised, and nothing is rolled back', async () => {
    // capacityFailure('INVALID_ID', …, 422): .status AND .code, exactly the shape
    // the import's capacity handler treats as an expected failure and rolls back for.
    const client = fakeClient();
    const summary = await reflectVerifiedReceiptsForBranchTx(client, { branchId: null });
    assert.deepEqual(summary, { branch_id: null, attempted: 0, reconciled: 0, pending: 0, reflected_pcs: 0,
        failures: [{ receipt_id: null, order_id: null, code: 'INVALID_ID' }] });
    assert.deepEqual(client.sql, [], 'no statement is issued at all, so there is nothing to unwind');
});

test('a database with no receipt tables reflects nothing and takes no savepoint', async () => {
    const client = fakeClient({ configured: false });
    assert.deepEqual(await reflectVerifiedReceiptsForBranchTx(client, { branchId: 4 }), EMPTY);
    assert.equal(client.sql.filter((statement) => /SAVEPOINT/.test(statement)).length, 0);
});

test('a failed SAVEPOINT is reported, and is never followed by a ROLLBACK TO it (3B001)', async () => {
    const client = fakeClient({ failOn: failing(/^SAVEPOINT receipt_reflection$/, { code: '57P01' }) });
    const summary = await reflectVerifiedReceiptsForBranchTx(client, { branchId: 4 });
    assert.deepEqual(summary, { ...EMPTY, failures: [{ receipt_id: null, order_id: null, code: '57P01' }] });
    assert.equal(client.sql.filter((statement) => /ROLLBACK TO SAVEPOINT receipt_reflection/.test(statement)).length, 0,
        'rolling back to a savepoint that was never taken raises 3B001 from inside the handler');
});

test('a failed catalogue probe is reported before any savepoint exists', async () => {
    const client = fakeClient({ failOn: failing(/to_regclass/, { code: '08006' }) });
    assert.deepEqual(await reflectVerifiedReceiptsForBranchTx(client, { branchId: 4 }),
        { ...EMPTY, failures: [{ receipt_id: null, order_id: null, code: '08006' }] });
    assert.equal(client.sql.filter((statement) => /ROLLBACK TO/.test(statement)).length, 0);
});

test('a half-applied schema unwinds to the read savepoint and is reported, not raised', async () => {
    const client = fakeClient({ failOn: failing(/SELECT id,order_id FROM inventory\.stock_receipts/, { code: '42P01' }) });
    const summary = await reflectVerifiedReceiptsForBranchTx(client, { branchId: 4 });
    // receiptFailure turns undefined_table into the code the receipt surfaces everywhere else.
    assert.deepEqual(summary, { ...EMPTY, failures: [{ receipt_id: null, order_id: null, code: 'RECEIPTS_NOT_CONFIGURED' }] });
    assert.ok(client.sql.some((statement) => /ROLLBACK TO SAVEPOINT receipt_reflection/.test(statement)),
        'this savepoint WAS taken, so it is the one that unwinds');
});

test('even a failing ROLLBACK returns a summary: the handler never throws from inside itself', async () => {
    const client = fakeClient({ failOn: failing(/stock_receipts|ROLLBACK TO SAVEPOINT receipt_reflection/, { code: '57P01' }) });
    const summary = await reflectVerifiedReceiptsForBranchTx(client, { branchId: 4 });
    assert.equal(summary.failures.length, 1);
    assert.equal(summary.attempted, 0);
});

/* The second defence. The call sits after capacity_publish has been RELEASEd,
   where the enclosing handler can no longer unwind, so it must carry a catch of
   its own that cannot rethrow. A future edit must not quietly drop it. The
   catch adds no SQL on purpose: stockStorageSource.test.js pins the exact
   savepoint sequence a publication issues, and that sequence is the contract. */
test('the stock import catches the reflection itself and never rethrows into the capacity handler', () => {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'services', 'stockStorage.service.js');
    const source = fs.readFileSync(file, 'utf8');
    const calls = [...source.matchAll(/await reflectVerifiedReceiptsForBranchTx\(/g)];
    assert.equal(calls.length, 1, 'one call site; give the same guard to any new one');
    const callAt = calls[0].index;
    const before = source.slice(0, callAt);
    // The hazard is real only because capacity_publish is already released here.
    assert.ok(before.lastIndexOf("RELEASE SAVEPOINT capacity_publish'") > before.lastIndexOf("query('SAVEPOINT capacity_publish'"),
        'this test exists because the call runs after capacity_publish is released');
    const tryAt = before.lastIndexOf('try {');
    assert.ok(tryAt > 0 && !before.slice(tryAt).includes('} catch'), 'the call must be the body of its own try');
    const after = source.slice(callAt);
    const handler = after.slice(after.indexOf('} catch'), after.indexOf('receiptReflections.push'));
    assert.match(handler, /failures:\[\{receipt_id:null,order_id:null,code:/,
        'the catch must turn the failure into a reported summary');
    assert.doesNotMatch(handler, /\bthrow\b/,
        'nothing the reflection raises may be rethrown into the publication loop');
});
