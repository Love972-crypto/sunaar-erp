/* GAP-15 server side: the Customer Directory download reads BOUNDED export
 * pages, not the screen's fixed PAGINATION_PAGE_SIZE.
 *
 * The owner asked (batch 14) for a Download button so a filtered segment can
 * leave the screen as a file, and the gap hunt's instruction was explicit:
 * it must not ship looping the 15-row route. One directory page costs a list
 * statement, a display statement, a purchase-summary statement and a
 * freshness read, so a 50,000-customer segment at fifteen rows a page is
 * 3,334 sequential rounds of that — the unbounded spinner GAP-07 was raised
 * to remove. (The screen page is now PAGINATION_PAGE_SIZE; the point holds
 * at any fixed screen page.)
 *
 * What is proved here, with a stub standing in for PostgreSQL so the numbers
 * are exact:
 *   1. The SCREEN path is untouched: fixed PAGINATION_PAGE_SIZE, bound as the
 *      page statement's own LIMIT/OFFSET, and perPage PAGINATION_PAGE_SIZE in
 *      the envelope.
 *   2. ?export=1 reads one bounded export page: LIMIT 1000 OFFSET 0, all
 *      SEGMENT customers (two screen pages and one row: 31 at a page of 15)
 *      in ONE list read (where screen pages would need three), and the
 *      envelope says perPage 1000 / pages 1.
 *   3. A silly perPage is clamped to EXPORT_PAGE_SIZE, never honoured.
 *   4. A later export page offsets by the export size (page 3 of 2,500 is
 *      OFFSET 2000), so a looping export covers the segment exactly once.
 *   5. An out-of-range export page is clamped against the EXPORT pages, not
 *      against the screen's — the old behaviour landed the caller on page 3
 *      of a SEGMENT-customer segment and returned nothing.
 *   6. The route passes it through, and only for a real export flag: ?export=0
 *      is the screen contract.
 *
 * No database: every statement is answered by the stub, and an unexpected one
 * throws.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { getCustomerDirectory } from '../src/controllers/crm.controller.js';
import { directory } from '../src/services/crmCustomer.service.js';
import { EXPORT_PAGE_SIZE, PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';

const owner = { role: 'super_admin' };
const isPageStatement = (sql) => /segments AS/.test(sql);
const isDisplayStatement = (sql) => /page_customers AS/.test(sql);
const fakeResponse = () => ({
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
});

const withQueries = async (query, work) => {
    const original = pool.query;
    pool.query = query;
    try { return await work(); } finally { pool.query = original; }
};

/* A synthetic customer base of `total` records. The page statement is answered
   from its own bound LIMIT/OFFSET (the last two parameters), so the stub can
   never return more than the server asked for — which is what makes the read
   counts below meaningful. */
const responder = ({ calls, total }) => {
    let lastKeys = [];
    return async (sql, params) => {
        calls.push({ sql, params });
        if (/FROM core\.v_active_branches/.test(sql)) return { rows: (params[0] || []).map((id) => ({ id })) };
        if (isPageStatement(sql)) {
            const [limit, offset] = params.slice(-2).map(Number);
            const rows = [];
            for (let index = offset; index < Math.min(offset + limit, total); index += 1) {
                rows.push({
                    id: 1000 + index,
                    unique_customer_id: `7/${String(index).padStart(5, '0')}`,
                    branch_id: 7,
                    customer_id: String(index).padStart(5, '0'),
                    match_rank: 0,
                    match_type: 'customer_code',
                    total_count: total,
                    exact_count: 0,
                });
            }
            lastKeys = rows.map((row) => row.unique_customer_id);
            return { rows };
        }
        if (isDisplayStatement(sql)) {
            return {
                rows: lastKeys.map((key, ord) => ({
                    id: 1000 + ord,
                    unique_customer_id: key,
                    customer_id: key.split('/')[1],
                    customer_name: 'Synthetic customer',
                    branch_id: 7,
                    created_date: '2024-04-02',
                    bill_count: 0,
                    kitty_status: 'none',
                    callback_state: 'none',
                    history_active_since: '2022-04-01',
                    coverage_gap: false,
                })),
            };
        }
        if (/customer_keys AS/.test(sql)) return { rows: [] };
        if (/payments\.system_flags/.test(sql)) return { rows: [] };
        if (/sales_bills AS/.test(sql)) return { rows: [] };
        throw new Error(`Unexpected query in the directory export test: ${sql.slice(0, 120)}`);
    };
};

/* Two full screen pages and one row (31 at a screen page of 15), so the
   screen genuinely needs three pages at any fixed PAGINATION_PAGE_SIZE while
   one export page still holds the whole segment. */
const SEGMENT = 2 * PAGINATION_PAGE_SIZE + 1;
const lastCustomerId = String(SEGMENT - 1).padStart(5, '0');

const pageWindows = (calls) => calls.filter(({ sql }) => isPageStatement(sql)).map(({ params }) => params.slice(-2).map(Number));

test('GAP-15: the screen keeps the fixed PAGINATION_PAGE_SIZE, and an export reads ONE bounded page instead of looping it', async () => {
    assert.ok(SEGMENT <= EXPORT_PAGE_SIZE, 'the segment must fit one export page for this proof');
    const screenCalls = [];
    const screen = await withQueries(responder({ calls: screenCalls, total: SEGMENT }), () => directory({ user: owner }));
    assert.deepEqual(pageWindows(screenCalls), [[PAGINATION_PAGE_SIZE, 0]], 'the screen contract is unchanged');
    assert.equal(screen.perPage, PAGINATION_PAGE_SIZE);
    assert.equal(screen.pages, 3);
    assert.equal(screen.total, SEGMENT);
    assert.equal(screen.rows.length, PAGINATION_PAGE_SIZE);
    assert.equal(screen.export, false);

    const exportCalls = [];
    const file = await withQueries(responder({ calls: exportCalls, total: SEGMENT }),
        () => directory({ user: owner, export: true, perPage: EXPORT_PAGE_SIZE }));
    assert.deepEqual(pageWindows(exportCalls), [[EXPORT_PAGE_SIZE, 0]], 'ONE read, bounded at the export page size');
    assert.equal(file.perPage, EXPORT_PAGE_SIZE);
    assert.equal(file.pages, 1, 'the segment is one export page, not three screen pages');
    assert.equal(file.rows.length, SEGMENT, 'every customer of the segment came back in that one read');
    assert.equal(file.export, true);
    assert.equal(exportCalls.filter(({ sql }) => isDisplayStatement(sql)).length, 1,
        'one display statement too — the per-page work is not repeated');
    /* The rows are the segment's, in order, with nothing lost or repeated. */
    assert.equal(file.rows[0].customer_id, '00000');
    assert.equal(file.rows.at(-1).customer_id, lastCustomerId);
    assert.equal(new Set(file.rows.map((row) => row.unique_customer_id)).size, SEGMENT);
});

test('GAP-15: the export page size is capped, and a later export page offsets by that size', async () => {
    const silly = [];
    const clamped = await withQueries(responder({ calls: silly, total: 2500 }),
        () => directory({ user: owner, export: true, perPage: 250000 }));
    assert.deepEqual(pageWindows(silly), [[EXPORT_PAGE_SIZE, 0]], 'a caller cannot ask for the whole base in one statement');
    assert.equal(clamped.perPage, EXPORT_PAGE_SIZE);
    assert.equal(clamped.pages, 3);
    assert.equal(clamped.rows.length, EXPORT_PAGE_SIZE);

    const third = [];
    const last = await withQueries(responder({ calls: third, total: 2500 }),
        () => directory({ user: owner, export: true, perPage: EXPORT_PAGE_SIZE, page: 3 }));
    assert.deepEqual(pageWindows(third), [[EXPORT_PAGE_SIZE, 2000]], 'page 3 of the EXPORT pages, not of the screen pages');
    assert.equal(last.page, 3);
    assert.equal(last.rows.length, 500);
    assert.equal(last.rows[0].customer_id, '02000');
});

test('GAP-15: an out-of-range export page clamps against the export pages, so the file is never empty', async () => {
    const calls = [];
    const result = await withQueries(responder({ calls, total: SEGMENT }),
        () => directory({ user: owner, export: true, perPage: EXPORT_PAGE_SIZE, page: 9 }));
    /* Page 9 is past the end, so the server probes page 1 and lands there.
       Clamped against the screen's PAGINATION_PAGE_SIZE it would have landed
       on page 3 — OFFSET 2000 of a SEGMENT-customer segment — and returned nothing. */
    assert.deepEqual(pageWindows(calls), [[EXPORT_PAGE_SIZE, 8000], [EXPORT_PAGE_SIZE, 0]]);
    assert.equal(result.page, 1);
    assert.equal(result.pages, 1);
    assert.equal(result.rows.length, SEGMENT);
});

test('GAP-15: the route passes the export page through, and only for a real export flag', async () => {
    const exported = [];
    const res = fakeResponse();
    await withQueries(responder({ calls: exported, total: SEGMENT }),
        () => getCustomerDirectory({ user: owner, query: { export: '1', perPage: String(EXPORT_PAGE_SIZE) } }, res));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.perPage, EXPORT_PAGE_SIZE);
    assert.equal(res.body.rows.length, SEGMENT);
    assert.deepEqual(pageWindows(exported), [[EXPORT_PAGE_SIZE, 0]]);

    /* '0' is not an export (utils/pagination.js exportRequested reads the query
       as text), so the screen contract still applies. */
    const screenCalls = [];
    const screenRes = fakeResponse();
    await withQueries(responder({ calls: screenCalls, total: SEGMENT }),
        () => getCustomerDirectory({ user: owner, query: { export: '0', perPage: '1000' } }, screenRes));
    assert.equal(screenRes.body.perPage, PAGINATION_PAGE_SIZE);
    assert.deepEqual(pageWindows(screenCalls), [[PAGINATION_PAGE_SIZE, 0]]);
});
