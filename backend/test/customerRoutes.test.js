import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import morgan from 'morgan';
import jwt from 'jsonwebtoken';
import { pool } from '../src/config/db.js';
import { skipSensitiveRequestLog, SENSITIVE_CRM_STEMS } from '../src/utils/requestLogPrivacy.js';

/* Actual router + JWT middleware, with no server.js/cron startup. Install both
 * pool barriers before importing the router: no test can fall through to a real
 * database connection. All customer identities and rows below are synthetic. */
const SECRET = 'customer-route-boundary-test-only-secret-not-a-deployment-secret';
const originalSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const originalConnect = pool.connect;
process.env.JWT_SECRET = SECRET;
let calls = [];
let connects = 0;
let releases = [];
let accessLogs = [];
let respond = () => { throw new Error('Unexpected mocked CRM database call.'); };
const query = async (channel, sql, params = []) => {
    const text = typeof sql === 'string' ? sql : sql?.text;
    const values = typeof sql === 'string' ? params : sql?.values || [];
    calls.push({ channel, sql: text, params: values });
    return respond({ channel, sql: text, params: values });
};
pool.query = (sql, params) => query('pool', sql, params);
pool.connect = async () => {
    connects += 1;
    return {
        query: (sql, params) => query('client', sql, params),
        release: (destroy) => { releases.push(destroy); },
    };
};
const { default: crmRouter } = await import('../src/routes/crm.routes.js');

const CUSTOMER = '25/SYNTH-C/7 +%?';
const BILL = '2026/25/SYNTH-B/8 +%?';
const PERIOD = 'from=2026-04-01&to=2026-04-30';
const billQuery = () => new URLSearchParams({ customerId: CUSTOMER, billId: BILL }).toString();
const protectedPaths = [
    `/customer-overview/${encodeURIComponent(CUSTOMER)}`,
    `/customer-mis?${PERIOD}`,
    `/customer-mis/export?${PERIOD}`,
    `/customer-bills?customerId=${encodeURIComponent(CUSTOMER)}`,
    `/customer-bill-items?${billQuery()}`,
    `/customer-bill-payments?${billQuery()}`,
    `/customer/${encodeURIComponent(CUSTOMER)}`,
];
/* The calling queue is operational work, so showroom staff and RSOs DO reach
   it — the service scopes each row instead. It still requires a token and
   still must never be cached or logged, which is what these paths cover. */
const callingPaths = [
    `/calling?q=${encodeURIComponent('SYNTH_PRIVATE_SEARCH')}`,
    `/calling/customer/${encodeURIComponent(CUSTOMER)}`,
    `/calling/preferences/${encodeURIComponent(CUSTOMER)}`,
];
const tokenFor = (role = 'super_admin', claims = {}, options = {}) => jwt.sign({
    sub: 900001, account_type: 'admin', branch_ids: [25], role, ...claims,
}, SECRET, { expiresIn: '5m', ...options });
let server;
let origin;
const request = async (path, { token = tokenFor(), headers = {} } = {}) => {
    const response = await fetch(`${origin}/api/crm${path}`, {
        headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), ...headers },
    });
    const text = await response.text();
    const body = response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text;
    assert.equal(response.headers.get('cache-control'), 'no-store', `${response.status} ${path} must never be HTTP-cached`);
    return { response, status: response.status, body, text };
};
const appendQuery = (path, queryString) => `${path}${path.includes('?') ? '&' : '?'}${queryString}`;
const assertNoDatabase = () => { assert.deepEqual(calls, []); assert.equal(connects, 0); };

test.before(async () => {
    const app = express();
    app.use(morgan('tiny', { skip: skipSensitiveRequestLog, stream: { write: (line) => accessLogs.push(line) } }));
    app.use(express.json());
    app.get('/api/health', (_req, res) => res.json({ ok: true }));
    app.use('/api/crm', crmRouter);
    server = http.createServer(app);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(() => {
    calls = []; connects = 0; releases = []; accessLogs = [];
    respond = () => { throw new Error('Unexpected mocked CRM database call.'); };
});
test.after(async () => {
    if (server) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
    pool.query = originalQuery;
    pool.connect = originalConnect;
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
    await pool.end();
});

test('actual CRM router requires a Bearer token before every customer reader or export', async () => {
    for (const path of protectedPaths) {
        const missing = await request(path, { token: null });
        assert.equal(missing.status, 401, path);
        assert.deepEqual(missing.body, { message: 'Authorization token required.' });
        const queryToken = await request(appendQuery(path, `access_token=${tokenFor()}`), { token: null });
        assert.equal(queryToken.status, 401, path);
        const wrongScheme = await request(path, { token: null, headers: { Authorization: `Basic ${tokenFor()}` } });
        assert.equal(wrongScheme.status, 401, path);
    }
    assertNoDatabase();
});

test('real JWT verification rejects malformed, wrong-signature, unsigned, expired and not-yet-valid tokens', async () => {
    const invalidTokens = [
        'not-a-jwt',
        jwt.sign({ role: 'super_admin' }, 'a-different-test-only-secret'),
        jwt.sign({ role: 'super_admin' }, '', { algorithm: 'none' }),
        tokenFor('super_admin', {}, { expiresIn: -60 }),
        tokenFor('super_admin', {}, { notBefore: '1h' }),
    ];
    for (const path of protectedPaths) {
        for (const token of invalidTokens) {
            const result = await request(path, { token });
            assert.equal(result.status, 401, path);
            assert.deepEqual(result.body, { message: 'Invalid or expired token.' });
            assert.equal(result.text.includes(token), false);
            assert.equal(result.text.includes(SECRET), false);
        }
    }
    assertNoDatabase();
});

test('all application non-CEO roles are denied before overview, MIS, export, item and payment queries', async () => {
    // Auth-account roles from schema.sql plus the vendor login role. Unknown
    // claims and an array containing the CEO role must also fail closed.
    for (const role of ['admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'inventory', 'vendor', 'unknown', 'SUPER_ADMIN', null, ['super_admin']]) {
        for (const path of protectedPaths) {
            const result = await request(path, { token: tokenFor(role) });
            assert.equal(result.status, 403, `${JSON.stringify(role)} ${path}`);
            assert.deepEqual(result.body, { message: 'You do not have permission to access this resource.' });
        }
    }
    assertNoDatabase();
});

test('query and header actor/role injection cannot elevate a valid non-CEO token', async () => {
    const injected = new URLSearchParams({
        role: 'super_admin', actorId: '1', actor: '{"role":"super_admin"}',
        'actor[role]': 'super_admin', 'user[role]': 'super_admin', 'user[branch_ids][]': '25',
    });
    for (const role of ['user', 'admin']) {
        for (const path of protectedPaths) {
            const result = await request(appendQuery(path, injected), {
                token: tokenFor(role, { branch_ids: [999] }),
                headers: { 'X-User-Role': 'super_admin', 'X-Actor-Id': '1' },
            });
            assert.equal(result.status, 403, path);
        }
    }
    assertNoDatabase();
});

test('encoded canonical customer path reaches the overview controller decoded exactly once', async () => {
    respond = () => ({ rows: [] });
    const result = await request(`/customer-overview/${encodeURIComponent(CUSTOMER)}?customerId=25%2FOTHER&role=user`);
    assert.equal(result.status, 404);
    assert.deepEqual(result.body, { message: 'Customer not found.' });
    assert.equal(calls.length, 4, 'the real customerProfile reader runs its four scoped reads');
    assert.ok(calls.every((call) => call.channel === 'pool' && call.params.length === 1 && call.params[0] === CUSTOMER));
    assert.equal(connects, 0);
    // A literal percent-encoded slash in a raw ID must not be decoded twice.
    calls = [];
    const literalPercentKey = '25/SYNTH-%2F';
    const literal = await request(`/customer-overview/${encodeURIComponent(literalPercentKey)}`);
    assert.equal(literal.status, 404);
    assert.ok(calls.every((call) => call.params[0] === literalPercentKey));
});

test('CEO overview success returns synthetic identity and incomplete source state with no-store', async () => {
    const identity = { unique_customer_id: CUSTOMER, branch_id: 25, customer_id: CUSTOMER.slice(3), customer_name: 'Synthetic Profile Only' };
    respond = ({ sql }) => {
        if (sql.includes('FROM crm.v_customers c')) return { rows: [identity] };
        if (sql.includes('AS total_bills')) return { rows: [{ total_bills: 0 }] };
        if (sql.includes('AS financial_to')) return { rows: [{ state: 'not_trading', active_since: null, financial_to: '2026-09-11', financial_expected_days: 0 }] };
        if (sql.includes('customer-call-opportunities:')) return { rows: [{ active_since: null, expected_days: 0 }] };
        return { rows: [] };
    };
    const result = await request(`/customer-overview/${encodeURIComponent(CUSTOMER)}`);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.identity, identity);
    assert.equal(result.body.source_quality.financial_amount_basis, 'unknown');
    assert.equal(result.body.lifetime.total_bills, null);
    assert.equal(connects, 0);
});

test('invalid CEO requests reach the intended scoped controller and fail before database access', async () => {
    const cases = [
        ['/customer-overview/%20', 'Customer ID is required.'],
        ['/customer-mis?from=2026-02-30&to=2026-04-30', 'from must be a valid YYYY-MM-DD date.'],
        [`/customer-mis?${PERIOD}&branchIds=25,bad`, 'branchIds must be a positive integer.'],
        ['/customer-mis/export?from=2026-02-30&to=2026-04-30', 'from must be a valid YYYY-MM-DD date.'],
        ['/customer-bill-items', 'Customer ID is required.'],
        ['/customer-bill-items?customerId=25%2FSYNTH', 'Bill ID is required.'],
        ['/customer-bill-payments', 'Customer ID is required.'],
        ['/customer-bill-payments?customerId=25%2FSYNTH', 'Bill ID is required.'],
    ];
    for (const [path, message] of cases) {
        const result = await request(path);
        assert.equal(result.status, 400, path);
        assert.deepEqual(result.body, { message });
    }
    assertNoDatabase();
});

test('bill ownership misses are customer-scoped 404s and never fall through to row reads', async () => {
    respond = () => ({ rows: [] });
    for (const endpoint of ['customer-bill-items', 'customer-bill-payments']) {
        calls = [];
        const result = await request(`/${endpoint}?${billQuery()}`);
        assert.equal(result.status, 404);
        assert.deepEqual(result.body, { message: 'Bill not found for this customer.' });
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].params, [CUSTOMER, BILL]);
        assert.match(calls[0].sql, /unique_customer_id=\$1 AND b\.unique_bill_id=\$2/);
    }
    assert.equal(connects, 0);
});

test('successful item and payment routes preserve exact customer/bill scope and fixed-15 page offsets', async () => {
    for (const [endpoint, row] of [
        ['customer-bill-items', { unique_bill_id: BILL, tagid: 'SYNTH-TAG', qty: 1 }],
        ['customer-bill-payments', { unique_bill_id: BILL, row_key: 'synthetic-only', invoice_amt: '-12.50', cash: null }],
    ]) {
        calls = [];
        respond = ({ sql }) => {
            if (/LIMIT 1\s*$/.test(sql)) return { rows: [{ unique_bill_id: BILL }] };
            if (sql.includes('COUNT(*)')) return { rows: [{ total: 16 }] };
            return { rows: [row] };
        };
        const result = await request(`/${endpoint}?${billQuery()}&page=2&perPage=1000&role=user&actorId=1`);
        assert.equal(result.status, 200, endpoint);
        assert.deepEqual(result.body.rows, [row]);
        assert.deepEqual(result.body.pagination, { page: 2, perPage: 15, total: 16, pages: 2 });
        assert.equal(calls.length, 3);
        assert.ok(calls.every((call) => call.params[0] === CUSTOMER && call.params[1] === BILL));
        assert.deepEqual(calls.find((call) => call.params.length === 4).params, [CUSTOMER, BILL, 15, 15]);
    }
    assert.equal(connects, 0);
});

test('MIS route passes normalized selection and literal search to its real reader, ignoring client actor claims', async () => {
    respond = ({ params }) => params.length === 8 ? { rows: [{
        summary: { net_sales: null }, registration_segments: [], buyer_segments: [], customers: [],
        pagination: { page: 2, pages: 2, total: 16 }, rso_options: [],
    }] } : { rows: [25, 26].map((id) => ({
        id, code: `SYNTH-${id}`, name: 'Synthetic showroom', active_since: '2026-04-01',
        expected_days: 30, crm_days: 0, payments_days: 0, sales_days: 0, kitty_state: 'missing',
    })) };
    const params = new URLSearchParams({ from: '2026-04-01', to: '2026-04-30', branchIds: '25,26',
        rso: '77', q: 'SYNTH_%', segment: 'unknown_purchase', page: '2', perPage: '1000', role: 'user', actorId: '1' });
    const result = await request(`/customer-mis?${params}`);
    assert.equal(result.status, 200);
    assert.equal(result.body.pagination.perPage, 15);
    assert.equal(result.body.coverage.complete, false);
    // 13 shared filter bindings + page.
    const facts = calls.find((call) => call.params.length === 14);
    assert.deepEqual(facts.params.slice(3), [[25, 26], ['77'], '%SYNTH\\_\\%%', 'unknown_purchase',
        null, null, null, null, null, null, 2]);
    assert.equal(facts.params.includes('user'), false);
    assert.equal(connects, 0);
});

test('export route streams synthetic CSV through its dedicated read-only mocked connection and releases it', async () => {
    let batches = 0;
    respond = ({ channel, sql }) => {
        assert.equal(channel, 'client');
        if (sql.includes('SELECT id FROM core.v_active_branches')) return { rows: [{ id: 25 }] };
        if (sql.startsWith('FETCH')) return { rows: batches++ ? [] : [{ unique_customer_id: '25/SYNTH', customer_name: 'Synthetic Only' }] };
        return { rows: [] };
    };
    const result = await request(`/customer-mis/export?${PERIOD}&branchId=25&role=user&actorId=1`);
    assert.equal(result.status, 200);
    assert.match(result.response.headers.get('content-type'), /text\/csv/);
    assert.equal(result.response.headers.get('cache-control'), 'no-store');
    assert.match(result.response.headers.get('content-disposition'), /customer-mis-2026-04-01-to-2026-04-30\.csv/);
    assert.match(result.text, /Synthetic Only/);
    assert.equal(connects, 1);
    assert.ok(calls.every((call) => call.channel === 'client'));
    assert.match(calls[0].sql, /BEGIN.*READ ONLY/);
    const declaration = calls.find((call) => call.sql.startsWith('DECLARE'));
    /* The export cursor must carry the SAME twelve filter bindings as the
       on-screen reader — a shorter list here would mean a different slice. */
    assert.deepEqual(declaration.params.slice(3), [[25], null, null, '', null, null, null, null, null, null]);
    assert.equal(declaration.params.length, 13);
    assert.equal(calls.at(-1).sql, 'ROLLBACK');
    assert.deepEqual(releases, [false]);
});

test('database failures are sanitized by each customer controller without SQL, connection or search leakage', async () => {
    const secretDetail = 'SYNTH_PRIVATE host=internal-db password=not-real SELECT customer_secret';
    respond = ({ sql }) => {
        if (sql === 'ROLLBACK') return { rows: [] };
        throw new Error(secretDetail);
    };
    /* Keyed by route, not by position: adding a customer route must not
       silently shift another route's expected message. */
    const messageFor = (path) => {
        if (path.startsWith('/customer-mis/export')) return 'Customer export could not be prepared. Try again.';
        if (path.startsWith('/customer-mis')) return 'Customer report could not be loaded. Try again.';
        if (path.startsWith('/customer-overview') || path.startsWith('/customer-bill')) {
            return 'Customer details could not be loaded. Try again.';
        }
        return 'CRM analytics request failed. Try again.';   // legacy /customer/:id
    };
    for (const path of protectedPaths) {
        const result = await request(appendQuery(path, 'q=SYNTH_PRIVATE'));
        assert.equal(result.status, 500, path);
        assert.deepEqual(result.body, { message: messageFor(path) }, path);
        assert.doesNotMatch(result.text, /SYNTH_PRIVATE|internal-db|password|SELECT|"(?:stack|detail)"\s*:/);
        assert.equal(result.text.includes(SECRET), false);
    }
    assert.equal(connects, 1);
    assert.deepEqual(releases, [false]);
});

test('actual morgan capture omits sensitive customer URLs, including uppercase, while safe URLs still log', async () => {
    for (const path of protectedPaths) {
        for (const spelling of [path, path.toUpperCase()]) {
            const result = await request(appendQuery(spelling, 'q=SYNTH_PRIVATE_SEARCH&customerId=25%2FSYNTH_PRIVATE_ID'), { token: null });
            assert.equal(result.status, 401);
        }
    }
    for (const path of ['/api/AI/status?context=SYNTH_PRIVATE_CONTEXT', '/api/TRAINING/MEDIA/synthetic?ticket=SYNTH_PRIVATE_TICKET']) {
        const response = await fetch(`${origin}${path}`);
        await response.text();
    }
    assert.deepEqual(accessLogs, [], 'private CRM, existing AI, and media URLs must all be excluded');
    const health = await fetch(`${origin}/api/health`);
    assert.equal(health.status, 200);
    await health.text();
    const sibling = await fetch(`${origin}/api/crm/customer-mis-diagnostic`);
    await sibling.text();
    assert.equal(accessLogs.length, 2);
    assert.match(accessLogs[0], /GET \/api\/health 200/);
    assert.match(accessLogs[1], /GET \/api\/crm\/customer-mis-diagnostic 401/);
    assert.doesNotMatch(accessLogs.join(''), /SYNTH_PRIVATE|customer-overview|customer-bill/);
    assertNoDatabase();
});

test('every customer stem is both no-store and excluded from the access log, by construction', async () => {
    /* Both concerns are driven by one exported list, so this asserts the list
       is actually wired into each — not that someone remembered twice. */
    for (const stem of SENSITIVE_CRM_STEMS) {
        const probe = `/${stem}/${encodeURIComponent(CUSTOMER)}?q=SYNTH_PRIVATE_SEARCH`;
        assert.equal(skipSensitiveRequestLog({ originalUrl: `/api/crm${probe}` }), true,
            `${stem} must be excluded from the access log`);
        // request() already asserts no-store on every reply, including 401.
        const result = await request(probe, { token: null });
        assert.equal(result.status, 401, `${stem} must require a token`);
    }
    // A longer sibling route is a DIFFERENT route and must keep logging.
    assert.equal(skipSensitiveRequestLog({ originalUrl: '/api/crm/customer-mis-diagnostic' }), false);
    assertNoDatabase();
});

test('calling routes need a token and stay uncached, but are not CEO-only', async () => {
    for (const path of callingPaths) {
        const anonymous = await request(path, { token: null });
        assert.equal(anonymous.status, 401, path);
        // A role with no calling entitlement at all is refused outright.
        const vendor = await request(path, { token: tokenFor('vendor') });
        assert.equal(vendor.status, 403, path);
    }
    /* The QUEUE itself must not be hidden from showroom staff — scope is
       applied per row inside the service, not by withholding the route.
       (Per-customer calling routes may still refuse a staff member who has no
       task for that customer; that is ownership, not route hiding.) */
    for (const role of ['branch_manager', 'user']) {
        const result = await request(`/calling?q=${encodeURIComponent('SYNTH_PRIVATE_SEARCH')}`, {
            token: tokenFor(role),
        });
        assert.notEqual(result.status, 403, `${role} must reach the queue and be scoped inside it`);
    }
});

test('a live bearer token in an SSE stream URL never reaches the access log', () => {
    /* EventSource cannot send an Authorization header, so /api/events/stream
       authenticates with ?token=<JWT>. The token itself is unavoidable in the
       URL; writing it into a log file is not. */
    const token = tokenFor();
    assert.equal(skipSensitiveRequestLog({ originalUrl: `/api/events/stream?token=${token}` }), true);
    assert.equal(skipSensitiveRequestLog({ originalUrl: '/api/EVENTS/stream?token=x' }), true);
    // A different route that merely starts with the same letters still logs.
    assert.equal(skipSensitiveRequestLog({ originalUrl: '/api/eventsomething' }), false);
});
