import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import morgan from 'morgan';
import { accessLogFormat, safeAccessRoute } from '../src/middleware/requestLogging.js';

test('access logs retain the route/status and exclude URL credentials, PII and Referer', async () => {
    const lines = [];
    const app = express();
    morgan.token('safe-route', safeAccessRoute);
    app.use(morgan(accessLogFormat, { stream: { write: line => lines.push(line) } }));
    app.get('/customer/:customerId', (_req, res) => res.json({ ok: true }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const origin = `http://127.0.0.1:${server.address().port}`;
        await fetch(`${origin}/customer/009876543210?search=private-name&token=private-token`, {
            headers: { Referer: 'https://example.test/?token=private-referrer' },
        });
        await fetch(`${origin}/private-unmatched-secret?token=private-token`);
        assert.match(lines[0], /GET \/customer\/:customerId 200/);
        assert.match(lines[1], /GET \[unmatched route\] 404/);
        assert.doesNotMatch(lines.join(''), /private|009876543210|search=|token=/);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('route patterns and missing routes never fall back to originalUrl', () => {
    assert.equal(safeAccessRoute({ originalUrl: '/secret' }), '[unmatched route]');
    assert.equal(safeAccessRoute({ route: { path: /secret/ }, url: '/secret' }), '[pattern route]');
});
